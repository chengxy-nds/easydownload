'use strict';
/* Super 下载 · 小程序版 */
App({
  globalData: {
    version: '1.1.0',
    // 服务器兜底：手机直连失败时，调独立站的 /api/parse 再试一次。
    vercelParseUrl: 'https://super-download-three.vercel.app/api/parse',
  },
});
