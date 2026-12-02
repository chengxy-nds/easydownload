'use strict';
/* 自定义 tabBar：图标纯 CSS 画（放大镜 / 时钟），不用图片文件——仓库只放文本文件，推送工具推不了二进制。 */
Component({
  data: {
    selected: 0,
    historyCount: 0,
    list: [
      { pagePath: '/pages/index/index', text: '解析', icon: 'search' },
      { pagePath: '/pages/history/history', text: '历史', icon: 'clock' },
    ],
  },

  methods: {
    switchTab(e) {
      const idx = Number((e.currentTarget.dataset && e.currentTarget.dataset.index) || 0) || 0;
      const item = this.data.list[idx];
      if (!item || this.data.selected === idx) return;
      wx.switchTab({ url: item.pagePath });
    },
  },
});
