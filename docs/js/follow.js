// Shows where the reader is, in the two lists of the sidebar.
//
// The reader is "at" the last heading (and the last code block) whose start is above
// a reading line. The line sits 30% down the window. The heading gets a mark in
// Contents. The block gets a mark in Code blocks. A mark is aria-current="location"
// on the link, and css/screen.css gives it a colour. When a mark moves outside the
// middle of its list, the list scrolls to bring the mark back.
//
// An IntersectionObserver brings the news, so the script has no scroll handler. Its
// root is a strip that runs from far above the window down to the reading line. An
// element touches the strip exactly when its start is above the line. The browser
// reports every element whose answer changed, also those that a fast scroll jumped
// over.
//
// Run it after the script of the template: that script moves the heading anchors to
// the boxes that this script watches.

(function followReading() {
  const READING_LINE_PERCENT = 30;
  // The strip must reach the top of the book, however far the reader has scrolled.
  const STRIP_REACH_PX = 5000000;
  // A mark closer than this share of the list height to an edge is moved to the middle.
  const EDGE_SHARE = 0.2;

  const main = document.querySelector("main");
  const contentsPanel = document.querySelector(".contents .panel-scroll");
  const blocksPanel = document.querySelector(".blocks .panel-scroll");
  if (main === null || contentsPanel === null || blocksPanel === null) {
    return;
  }

  // Each list has its panel, its targets in book order, and the index of the
  // target that is marked now (-1 for none).
  function makeList(panel, elements) {
    const linkById = new Map();
    for (const link of panel.querySelectorAll('a[href^="#"]')) {
      linkById.set(link.getAttribute("href").slice(1), link);
    }
    const targets = [];
    for (const element of elements) {
      const link = linkById.get(element.id);
      if (link === undefined) {
        continue;
      }
      targets.push({ element: element, link: link, isAboveLine: false });
    }
    return { panel: panel, targets: targets, markedIndex: -1 };
  }

  // A heading starts at its chapter mark or at its box. The title of the book keeps
  // its own anchor.
  const headingElements = main.querySelectorAll(":scope > h1, .chapter-mark, .h3-box, .h4-box");
  const blockElements = main.querySelectorAll(".code-block[id]");
  const lists = [
    makeList(contentsPanel, headingElements),
    makeList(blocksPanel, blockElements),
  ];

  function findLastAboveLine(list) {
    for (let index = list.targets.length - 1; index >= 0; index--) {
      if (list.targets[index].isAboveLine) {
        return index;
      }
    }
    return -1;
  }

  function scrollIntoMiddle(panel, link) {
    const panelBox = panel.getBoundingClientRect();
    const linkBox = link.getBoundingClientRect();
    const edge = panelBox.height * EDGE_SHARE;
    const isTooHigh = linkBox.top < panelBox.top + edge;
    const isTooLow = linkBox.bottom > panelBox.bottom - edge;
    if (!isTooHigh && !isTooLow) {
      return;
    }
    // Move only the panel. scrollIntoView() would also move the page, which is
    // wrong when the sidebar stands above the text (narrow windows).
    const linkMiddle = linkBox.top - panelBox.top + panel.scrollTop + linkBox.height / 2;
    // A smooth scroll needs the list on screen: Firefox skips it for a list that
    // stands above the window (narrow windows). Then the list jumps.
    const wantsLessMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isOnScreen = panelBox.bottom > 0 && panelBox.top < window.innerHeight;
    panel.scrollTo({
      top: linkMiddle - panelBox.height / 2,
      behavior: wantsLessMotion || !isOnScreen ? "auto" : "smooth",
    });
  }

  function updateMark(list) {
    const newIndex = findLastAboveLine(list);
    if (newIndex === list.markedIndex) {
      return;
    }
    if (list.markedIndex >= 0) {
      list.targets[list.markedIndex].link.removeAttribute("aria-current");
    }
    list.markedIndex = newIndex;
    if (newIndex >= 0) {
      const link = list.targets[newIndex].link;
      link.setAttribute("aria-current", "location");
      scrollIntoMiddle(list.panel, link);
    }
  }

  // Find the list and the target of an element that the observer reports.
  const ownerOfElement = new Map();
  for (const list of lists) {
    for (const target of list.targets) {
      ownerOfElement.set(target.element, { list: list, target: target });
    }
  }

  function onStripChange(entries) {
    const changedLists = new Set();
    for (const entry of entries) {
      const owner = ownerOfElement.get(entry.target);
      owner.target.isAboveLine = entry.isIntersecting;
      changedLists.add(owner.list);
    }
    for (const list of changedLists) {
      updateMark(list);
    }
  }

  const belowLinePercent = 100 - READING_LINE_PERCENT;
  const observer = new IntersectionObserver(onStripChange, {
    rootMargin: STRIP_REACH_PX + "px 0px -" + belowLinePercent + "% 0px",
  });
  for (const element of ownerOfElement.keys()) {
    observer.observe(element);
  }
})();
