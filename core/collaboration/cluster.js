'use strict';

const { randomUUID } = require('node:crypto');
const { createAccountTransport } = require('../account-transport');

const actions = new Set(['list','invite','approve','delivery','decide','revoke']);
const failure = (status,message,delivery = 'not_sent') => Object.assign(Error(message),{status,delivery});
const denied = () => failure(403,'仅允许同一集群的完整成员直接管理执行机的分享');
const unavailable = () => failure(503,'执行机暂时无法直连或尚未升级，未改道或重发');

// Only owner operations on hosted shares cross this boundary. Guest credentials,
// relay administration and the guest wire protocol stay on their own panel.
function createClusterSharing({ config, peer, local }) {
  const {nodeId:self, members, token} = config;
  const transport = createAccountTransport(token);
  const identities = new WeakMap(), pending = new Map();
  const full = id => members.some(m => m.id === id && !m.witness);
  const current = (id,connection) => connection && !connection.closed && peer(id) === connection &&
    id !== self && full(self) && full(id);
  const purpose = (from,to,id) => JSON.stringify(['collaboration/v1',config.clusterId,from,to,id]);

  function bind(from,connection) {
    connection.handle('collaboration.identity', ({target}) => {
      if (!current(from,connection) || target !== self) throw denied();
      return transport.identity();
    });
    connection.handle('collaboration.manage', async ({target,id,packet}) => {
      if (!current(from,connection) || target !== self || packet?.credentialVersion !== 2 ||
          typeof id !== 'string' || id.length !== 36) throw denied();
      const scope = purpose(from,self,id);
      let request;
      try { request = transport.receive(packet,scope); } catch { throw denied(); }
      const {method,input} = request || {};
      if (!actions.has(method) || !input || typeof input !== 'object' || Array.isArray(input) ||
          Object.hasOwn(input,'machineId') || Object.hasOwn(input,'grantId')) throw denied();
      // Never call the router recursively. The local service rechecks ownership,
      // run generation, the listening address and every approval.
      let result;
      try {
        result = await local(method,input);
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        throw failure(503,'分享处理结果未知，请核对记录','unknown');
      }
      if (method === 'list') {
        const {origin,relay,hosted} = result;
        result = {origin,relay,hosted};
      }
      return transport.packet(result,packet,scope + '/reply');
    });
  }

  async function remote(machineId,method,input) {
    if (!actions.has(method) || !full(self) || !full(machineId) || machineId === self) throw denied();
    const connection = peer(machineId);
    if (!current(machineId,connection)) throw unavailable();
    const id = randomUUID(), scope = purpose(self,machineId,id);
    let identity = identities.get(connection), packet;
    try {
      identity ||= await connection.call('collaboration.identity',{target:machineId},{timeout:1800});
      if (identity?.credentialVersion !== 2 || !current(machineId,connection)) throw unavailable();
      packet = transport.packet({method,input},identity,scope);
      identities.set(connection,identity);
    } catch { throw unavailable(); }
    try {
      const reply = await connection.call('collaboration.manage',{target:machineId,id,packet},
        {timeout:method === 'list' ? 2000 : 15000});
      if (current(machineId,connection)) return transport.receive(reply,scope + '/reply',identity);
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      if (error.delivery === 'not_sent') throw unavailable();
    }
    throw failure(503,'分享结果未知，请核对记录，不要重复提交','unknown');
  }

  async function directory(member) {
    const machineId = member.id, host = {machineId,label:member.label || machineId};
    let read = pending.get(machineId);
    if (!read) {
      read = remote(machineId,'list',{});
      pending.set(machineId,read);
    }
    try {
      const {origin,relay,hosted} = await read;
      return {host:{...host,origin,relay},hosted:hosted.map(row=>({...row,machineId}))};
    } catch {
      return {host:{...host,unavailable:true},hosted:[]};
    } finally {
      if (pending.get(machineId) === read) pending.delete(machineId);
    }
  }
  async function owner(method,{machineId,...input}) {
    const localAlias = machineId === 'local' && !members.some(m=>m.id === machineId);
    if (machineId !== undefined && machineId !== self && !localAlias) {
      if (method === 'list') throw denied();
      pending.delete(machineId);
      try { return await remote(machineId,method,input); }
      finally { pending.delete(machineId); }
    }
    const result = await local(method,input);
    if (method !== 'list' || !full(self)) return result;
    const peers = await Promise.all(members.filter(m=>m.id !== self && !m.witness).map(directory));
    return {...result,hosts:peers.map(p=>p.host),hosted:result.hosted.concat(...peers.map(p=>p.hosted))};
  }
  return {bind,owner};
}

module.exports = {createClusterSharing};
