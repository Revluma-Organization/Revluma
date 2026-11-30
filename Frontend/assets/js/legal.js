/*
 * Legal pages: builds the "On this page" list from the h2 headings and
 * highlights the section being read. Content stays fully readable without JS.
 */
(function () {
  if (window.location.pathname.endsWith('.html')) {
    window.history.replaceState(null, '', window.location.pathname.replace(/\.html$/, '') + window.location.search + window.location.hash);
  }

  function slug(text) {
    return text.trim().toLowerCase().replace(/^\d+\.\s*/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  document.addEventListener('DOMContentLoaded', function () {
    var content = document.getElementById('main-content');
    var list = document.getElementById('toc-list');
    if (!content || !list) return;

    var headings = Array.prototype.slice.call(content.querySelectorAll('.lg-prose h2'));
    var links = headings.map(function (heading) {
      if (!heading.id) heading.id = slug(heading.textContent);
      var item = document.createElement('li');
      var link = document.createElement('a');
      link.href = '#' + heading.id;
      link.textContent = heading.textContent;
      item.appendChild(link);
      list.appendChild(item);
      return link;
    });
    if (!links.length || !('IntersectionObserver' in window)) return;

    function activate(index) {
      links.forEach(function (link, i) {
        link.classList.toggle('is-active', i === index);
        if (i === index) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) activate(headings.indexOf(entry.target));
      });
    }, { rootMargin: '-96px 0px -65% 0px', threshold: 0 });

    headings.forEach(function (heading) { observer.observe(heading); });
    activate(0);
  });
})();
