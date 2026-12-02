'use strict';
/**
 * 文案存 .txt（小程序版）：
 * 把标题 + 正文 + 标签 + 原链接拼成一个 .txt 文件，写到小程序本地用户目录，
 * 再用 wx.openDocument 打开，用户可以在打开的文档里查看，并通过系统分享菜单
 * 自行保存 / 分享。
 *
 * 注意：小程序没有像网页那样的“下载文件到系统文件 App”的能力，文件只能先写
 * 到小程序自己的用户目录，再由用户在打开的文档里手动另存。这是平台限制，
 * 不是代码没做——README 第 6 节如实写了这一点。
 * 另外 wx.openDocument 对 txt 的支持以真机实测为准；如果真机上打不开，
 * 会返回明确的失败提示（不静默失败），备选方案是 wx.shareFileMessage。
 */

function sanitizeFilename(name) {
  const s = String(name || '')
    .replace(/[\/\\:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, 30);
}

/** 文件名：标题前 30 字，去掉非法字符；空标题时用“文案.txt”。 */
function copyTxtFilename(data) {
  const base = sanitizeFilename(data && data.title);
  return (base || '文案') + '.txt';
}

/** .txt 内容：标题 + 正文 + 标签 + 原链接，有一项才写一项。 */
function buildCopyTxt(data) {
  const d = data || {};
  const tagsLine = (d.tags || []).map((t) => '#' + t).join(' ');
  return [d.title || '', d.body || '', tagsLine, d.sourceUrl || '']
    .filter(Boolean)
    .join('\n');
}

function utf8ByteLength(s) {
  return encodeURIComponent(String(s || '')).replace(/%[0-9A-F]{2}/g, 'x').length;
}

/**
 * 写文件并打开文档。
 * @param {object} wxObj - 微信 wx 对象（传参是为了单测能注入 mock wx）
 * @param {object} data - 解析结果 { title, body, tags, sourceUrl }
 * @returns {Promise<{ok: boolean, filePath: string, filename: string, size: number}>}
 * 失败时 reject 一个带具体原因的 Error。
 */
function saveCopyTxt(wxObj, data) {
  const filename = copyTxtFilename(data);
  const content = buildCopyTxt(data);
  const filePath = wxObj.env.USER_DATA_PATH + '/' + filename;
  const fsm = wxObj.getFileSystemManager();
  return new Promise((resolve, reject) => {
    fsm.writeFile({
      filePath,
      data: content,
      encoding: 'utf8',
      success: () => {
        wxObj.openDocument({
          filePath,
          fileType: 'txt',
          success: () => resolve({ ok: true, filePath, filename, size: utf8ByteLength(content) }),
          fail: (err) =>
            reject(new Error('打开文档失败：' + ((err && err.errMsg) || '未知原因') + '，文件已写入 ' + filename + '，可重试一次')),
        });
      },
      fail: (err) => reject(new Error('写入文件失败：' + ((err && err.errMsg) || '未知原因'))),
    });
  });
}

module.exports = { sanitizeFilename, copyTxtFilename, buildCopyTxt, utf8ByteLength, saveCopyTxt };
