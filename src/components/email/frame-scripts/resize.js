(function () {
  var last = -1
  function send() {
    var height = Math.max(
      document.documentElement.scrollHeight || 0,
      document.body ? document.body.scrollHeight : 0
    )
    if (height !== last && window.parent !== window) {
      last = height
      window.parent.postMessage(
        { type: "emailer-resize", height: height },
        "*"
      )
    }
  }
  if (typeof ResizeObserver !== "undefined") {
    var observer = new ResizeObserver(send)
    observer.observe(document.documentElement)
    if (document.body) observer.observe(document.body)
  }
  window.addEventListener("load", send)
  document.addEventListener("DOMContentLoaded", send)
  send()
})()
