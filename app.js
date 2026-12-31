// app.js

App({
  onLaunch() {
    if (wx.cloud) {
      // 使用云开发默认环境；内容安全检测云函数 contentCheck 需要部署到该环境。
      wx.cloud.init({ traceUser: false })
    }
  }
})
