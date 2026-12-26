'use strict';

const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const MiB = 1024 ** 2;
const START = 12 * MiB;
const TARGET = 16 * MiB;
const MAX_INPUT = 512 * MiB;
const cache = require('../../core/bounded-map').createBoundedMap({
  maxEntries:128, maxBytes:16 * MiB, ttlMs:10 * 60 * 1000, sizeOf:value=>value.length,
});

// Cache only smaller previews, never original attachments. The CLI resends
// the same observations on every tool step. Keep decoding off the JS thread.
async function preview(uri, edge, quality) {
  if (typeof uri !== 'string' || uri.length < 32768 || uri.length > 32 * MiB ||
      !/^data:image\/(png|jpeg|webp);base64,/.test(uri)) return uri;
  const key = edge + ':' + quality + ':' + createHash('sha256').update(uri).digest('hex');
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const raw = Buffer.from(uri.slice(uri.indexOf(',') + 1),'base64');
    const {width,height,type} = require('image-size').imageSize(raw);
    if (!['png','jpg','webp'].includes(type) || !width || !height ||
        width * height > 24e6 || Math.max(width,height)>16384) return uri;
    // Do not turn animations into their first frame.
    if ((type === 'png' && raw.includes('acTL')) || (type === 'webp' && raw.includes('ANIM'))) return uri;
    const { Transformer, ResizeFit } = require('@napi-rs/image');
    const image = new Transformer(raw).rotate();
    if (Math.max(width,height)>edge) image.resize(edge,edge,undefined,ResizeFit.Inside);
    const encoded = await image.webp(quality);
    const result = 'data:image/webp;base64,' + encoded.toString('base64');
    if (result.length >= uri.length) return uri;
    cache.set(key,result);
    return result;
  } catch {
    // Invalid files and platforms without the optional native binding keep
    // the original. Never replace a user's image with an empty attachment.
    return uri;
  }
}

async function compress(block, tool, strong, stats) {
  if (tool && block?.type === 'input_text') block.text = shortenOutput(block.text,strong,stats);
  if (block?.type !== 'input_image') return;
  const uri = await preview(block.image_url,tool ? (strong ? 640 : 1280) : (strong ? 1280 : 2048),strong ? 72 : 85);
  if (uri === block.image_url) return;
  stats.compressedImages = (stats.compressedImages || 0) + 1;
  stats.savedBytes = (stats.savedBytes || 0) + block.image_url.length - uri.length;
  block.image_url = uri;
}

// Assemble one block at a time, so a long sequence of screenshots
// does not have to fit the old 64 MiB pre-compression buffer. Limit both the
// raw stream and retained JSON independently. Do not modify schemas or tools.
async function readLarge(req, stats, cancelled, prefix = []) {
  const Parser = require('stream-json/Parser');
  const Assembler = require('stream-json/Assembler');
  const doc = new Assembler();
  let bytes = 0, retained = 0, tokens = 0, stringLength = 0;
  async function* source() {
    for (const chunk of prefix) {
      bytes += chunk.length;
      yield chunk;
    }
    prefix.length = 0;
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      bytes += chunk.length;
      if (bytes > MAX_INPUT || cancelled()) throw Error('request limit');
      yield chunk;
    }
  }
  await pipeline(source(),new Parser({streamValues:false,streamStrings:true}),async stream=>{
    for await (const token of stream) {
      if (token.name === 'stringChunk') {
        stringLength += token.value.length;
        if (stringLength > 40 * MiB) throw Error('single value limit');
        continue;
      }
      if (token.name === 'startString') stringLength = 0;
      if (++tokens > 1000000 || doc.depth > 128 || cancelled()) throw Error('request limit');
      if (token.name === 'keyValue' && token.value === '__proto__') throw Error('invalid key');
      if (token.name === 'endObject' && (doc.depth === 5 || doc.depth === 3)) {
        const [root,index,field,part] = doc.path;
        const before = stats.savedBytes || 0;
        if (root === 'input' && Number.isInteger(index)) {
          // Process each attachment before retaining its siblings. JSON field
          // order is not significant: role and item type can arrive last.
          if (Number.isInteger(part) && (field === 'content' || field === 'output')) {
            await compress(doc.current,field === 'output',false,stats);
          } else if (doc.depth === 3 && doc.current.type === 'function_call_output') {
            doc.current.output = shortenOutput(doc.current.output,false,stats);
          }
        }
        retained -= (stats.savedBytes || 0) - before;
      }
      if (typeof token.value === 'string') retained += Buffer.byteLength(token.value);
      if (retained > 64 * MiB) throw Error('retained request limit');
      doc.consume(token);
    }
  });
  stats.originalBytes = bytes;
  return doc.current;
}

function shortenOutput(text, strong, stats) {
  const keep = strong ? 32 * 1024 : 128 * 1024;
  if (typeof text !== 'string' || text.length <= keep * 4) return text;
  const result = text.slice(0,keep) + '\n[Middle of long tool output omitted for request size. Read the source for details.]\n' + text.slice(-keep);
  stats.shortenedOutputs = (stats.shortenedOutputs || 0) + 1;
  stats.savedBytes = (stats.savedBytes || 0) + Buffer.byteLength(text) - Buffer.byteLength(result);
  return result;
}

async function compressItem(item,strong,stats,cancelled) {
  const tool = item?.type === 'function_call_output';
  if (tool && typeof item.output === 'string') {
    item.output = shortenOutput(item.output,strong,stats);
    return;
  }
  const blocks = tool ? item.output : item?.role === 'user' ? item.content : null;
  if (!Array.isArray(blocks)) return;
  for (const block of blocks) {
    if (cancelled()) return;
    await compress(block,tool,strong,stats);
  }
}

async function reduceFurther(payload, stats, cancelled) {
  if (!Array.isArray(payload?.input)) return;
  for (const item of payload.input) {
    if (cancelled()) return;
    await compressItem(item,true,stats,cancelled);
  }
}

module.exports = { START, TARGET, readLarge, reduceFurther };
