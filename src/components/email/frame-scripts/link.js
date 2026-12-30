(function () {
  var type = "emailer-link"
  var hovered = null

  function anchorFrom(target) {
    if (!target || typeof target.closest !== "function") return null
    return target.closest("a[href]")
  }

  function hrefOf(anchor) {
    var href = anchor.getAttribute("href")
    return typeof href === "string" ? href.trim() : ""
  }

  function textOf(anchor) {
    var text = anchor.textContent || ""
    return text.length > 500 ? text.slice(0, 500) : text
  }

  function post(kind, anchor) {
    if (window.parent === window) return
    window.parent.postMessage(
      {
        type: type,
        kind: kind,
        href: hrefOf(anchor),
        text: textOf(anchor),
      },
      "*"
    )
  }

  document.addEventListener(
    "click",
    function (event) {
      var anchor = anchorFrom(event.target)
      if (!anchor) return
      event.preventDefault()
      post("click", anchor)
    },
    true
  )

  document.addEventListener(
    "auxclick",
    function (event) {
      var anchor = anchorFrom(event.target)
      if (!anchor) return
      event.preventDefault()
      post("click", anchor)
    },
    true
  )

  document.addEventListener(
    "mouseover",
    function (event) {
      var anchor = anchorFrom(event.target)
      if (!anchor || anchor === hovered) return
      hovered = anchor
      post("hover", anchor)
    },
    true
  )

  document.addEventListener(
    "mouseout",
    function (event) {
      var anchor = anchorFrom(event.target)
      if (!anchor || anchor !== hovered) return
      var related = event.relatedTarget
      if (related && typeof anchor.contains === "function" && anchor.contains(related)) {
        return
      }
      hovered = null
      post("leave", anchor)
    },
    true
  )
})()
