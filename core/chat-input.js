const { imageLimits, imageBytes } = require('../conversation-state');
function imageContent(images = []) {
  if (!Array.isArray(images) || images.length > imageLimits.count) throw new Error(`最多附带 ${imageLimits.count} 张图片`);
  let total = 0;
  return images.map(image => {
    if (!image || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mimeType) || typeof image.data !== 'string') throw new Error('图片格式不受支持');
    const bytes = imageBytes(image.data);
    if (bytes <= 0 || bytes > imageLimits.single || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw new Error('图片格式无效或超过 5 MB');
    total += bytes;
    if (total > imageLimits.total) throw new Error('图片合计超过 20 MB，请分批发送');
    return { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } };
  });
}
function imageMessage(prompt, content, gatewayContext = '') {
  return { type: 'user', message: { role: 'user', content: [...(gatewayContext ? [{ type: 'text', text: gatewayContext }] : []), ...content.flatMap((image, i) => [{ type: 'text', text: `[Image #${i + 1}]` }, image]), { type: 'text', text: prompt || '请查看这些图片。' }] } };
}
module.exports = { imageContent, imageMessage };
