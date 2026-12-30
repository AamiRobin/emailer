(function () {
  var params = {
    commandType: "emailer-find-command",
    stateType: "emailer-find-state",
    openType: "emailer-find-open-request",
    escapeType: "emailer-find-escape-request",
    markAttr: "data-emailer-find",
    activeAttr: "data-emailer-find-active",
    maxMatches: 2000,
  }
  let seqSeen = -1
  let activeIndex = -1
  let marks = []

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return
    const data = event.data
    if (typeof data !== "object" || data === null) return
    if (data.type !== params.commandType) return
    if (typeof data.seq !== "number" || !isFinite(data.seq)) return
    if (data.seq < seqSeen) return
    seqSeen = data.seq
    if (data.action === "search") {
      clearMarks()
      const term = typeof data.term === "string" ? data.term : ""
      const count = term === "" ? 0 : highlight(term)
      setActive(-1)
      report(count, -1)
    } else if (data.action === "activate") {
      setActive(typeof data.index === "number" ? data.index : -1)
      report(marks.length, activeIndex)
    } else if (data.action === "clear") {
      clearMarks()
      setActive(-1)
      report(0, -1)
    }
  })

  window.addEventListener("keydown", function (event) {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      typeof event.key === "string" &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault()
      post({ type: params.openType })
      return
    }
    if (event.key === "Escape") {
      post({ type: params.escapeType })
    }
  })

  function post(message) {
    if (window.parent !== window) {
      window.parent.postMessage(message, "*")
    }
  }

  function report(count, active) {
    post({ type: params.stateType, seq: seqSeen, count: count, active: active })
  }

  function highlight(term) {
    const lowerTerm = term.toLowerCase()
    if (lowerTerm === "" || !document.body) return 0
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: function (node) {
          const value = node.nodeValue
          if (!value || value.toLowerCase().indexOf(lowerTerm) === -1) {
            return NodeFilter.FILTER_REJECT
          }
          let parent = node.parentNode
          while (parent && parent !== document.body) {
            const name = parent.nodeName
            if (
              name === "SCRIPT" ||
              name === "STYLE" ||
              name === "NOSCRIPT" ||
              name === "TEXTAREA" ||
              name === "MARK"
            ) {
              return NodeFilter.FILTER_REJECT
            }
            parent = parent.parentNode
          }
          return NodeFilter.FILTER_ACCEPT
        },
      }
    )
    const nodes = []
    while (walker.nextNode()) {
      nodes.push(walker.currentNode)
      if (nodes.length >= params.maxMatches) break
    }
    for (let i = 0; i < nodes.length; i++) {
      if (marks.length >= params.maxMatches) break
      highlightTextNode(nodes[i], lowerTerm)
    }
    return marks.length
  }

  function highlightTextNode(node, lowerTerm) {
    const text = node.nodeValue || ""
    const lower = text.toLowerCase()
    const fragment = document.createDocumentFragment()
    let pos = 0
    let index = lower.indexOf(lowerTerm)
    while (index !== -1 && marks.length < params.maxMatches) {
      if (index > pos) {
        fragment.appendChild(document.createTextNode(text.slice(pos, index)))
      }
      const mark = document.createElement("mark")
      mark.setAttribute(params.markAttr, "")
      mark.appendChild(
        document.createTextNode(text.slice(index, index + lowerTerm.length))
      )
      fragment.appendChild(mark)
      marks.push(mark)
      pos = index + lowerTerm.length
      index = lower.indexOf(lowerTerm, pos)
    }
    if (pos === 0) return
    if (pos < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(pos)))
    }
    if (node.parentNode) {
      node.parentNode.replaceChild(fragment, node)
    }
  }

  function clearMarks() {
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i]
      const parent = mark.parentNode
      if (!parent) continue
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark)
      }
      parent.removeChild(mark)
      parent.normalize()
    }
    marks = []
  }

  function setActive(index) {
    if (activeIndex >= 0 && activeIndex < marks.length) {
      const previous = marks[activeIndex]
      if (previous) previous.removeAttribute(params.activeAttr)
    }
    activeIndex = -1
    if (index < 0 || index >= marks.length) return
    const mark = marks[index]
    if (!mark) return
    mark.setAttribute(params.activeAttr, "")
    activeIndex = index
    if (typeof mark.scrollIntoView === "function") {
      mark.scrollIntoView({ block: "center" })
    }
  }
})()
