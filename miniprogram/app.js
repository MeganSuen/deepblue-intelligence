'use strict';

const api = require('./utils/api');

const welcomePage = 'pages/welcome/welcome';
const intelUrl = '/pages/intel/intel';

App({
  globalData: { runMode: api.mode },
  onLaunch({ path } = {}) {
    api.startDemo();
    if (path && path !== welcomePage) wx.reLaunch({ url: '/' + welcomePage });
    if (api.mobileEnabled) return;
    api.connectDevtoolsPreview().then(connected => {
      const page = getCurrentPages().slice(-1)[0];
      if (connected && page?.route === welcomePage) page.onMobileRefresh?.(false);
    }).catch(error => wx.showToast({ title: error.message, icon: 'none' }));
  },
  onShow() {
    if (!api.mobileEnabled) return;
    return this.refreshMobile();
  },
  refreshMobile() {
    const render = failed => {
      const page = getCurrentPages().slice(-1)[0];
      if (page?.route === welcomePage) page.onMobileRefresh?.(failed);
      else if (page?.data && 'cloudMessage' in page.data) page.setData({ cloudMessage: api.mobileDataMessage() });
    };
    return api.connectMobile().then(() => render(false)).catch(error => {
      if (error.code === 'MOBILE_AUTH_REQUIRED' && api.disconnectMobile() &&
          getCurrentPages().slice(-1)[0]?.route !== welcomePage) wx.reLaunch({ url: intelUrl });
      else render(true);
    });
  }
});
