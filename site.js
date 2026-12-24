/* Shared behaviour for every page: theme switch, mobile menu, and the live
   service status on public pages. Loaded before page scripts. */
(function () {
    var API_BASE = (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
        ? 'http://localhost:5000'
        : 'https://sentinelops-api-xrjl.onrender.com';
    window.SENTINEL_API = API_BASE;

    // Motion: start states for animations apply only when the visitor allows motion
    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduceMotion) document.documentElement.classList.add('motion-ok');

    // Counts a number up from 0. Used by the console's stat cards.
    function countUp(el, target, duration) {
        target = Number(target);
        if (reduceMotion || !isFinite(target) || target <= 0) { el.textContent = isFinite(target) ? target.toLocaleString() : '–'; return; }
        var from = Number(String(el.dataset.value || 0)) || 0;
        el.dataset.value = target;
        if (from === target) { el.textContent = target.toLocaleString(); return; }
        var start = null, d = duration || 900;
        function frame(t) {
            if (start === null) start = t;
            var p = Math.min(1, (t - start) / d);
            var eased = 1 - Math.pow(1 - p, 3);
            el.textContent = Math.round(from + (target - from) * eased).toLocaleString();
            if (p < 1) requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    }
    window.SentinelMotion = { reduce: reduceMotion, countUp: countUp };

    // Theme: "light", "dark", or unset to follow the system setting
    var root = document.documentElement;
    var saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);

    function currentTheme() {
        var set = root.getAttribute('data-theme');
        if (set) return set;
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    function syncThemeButtons() {
        var dark = currentTheme() === 'dark';
        document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
            btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
            btn.setAttribute('title', dark ? 'Light theme' : 'Dark theme');
            var use = btn.querySelector('use');
            if (use) use.setAttribute('href', 'icons.svg#' + (dark ? 'sun' : 'moon'));
        });
    }

    document.addEventListener('DOMContentLoaded', function () {
        syncThemeButtons();
        document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var next = currentTheme() === 'dark' ? 'light' : 'dark';
                root.setAttribute('data-theme', next);
                localStorage.setItem('theme', next);
                syncThemeButtons();
            });
        });

        // Mobile menu on public pages
        var toggle = document.querySelector('[data-nav-toggle]');
        var nav = document.querySelector('.site-nav');
        if (toggle && nav) {
            toggle.addEventListener('click', function () {
                var open = nav.classList.toggle('open');
                toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            });
        }

        // Header shadow once the page scrolls
        var header = document.querySelector('.site-header');
        if (header) {
            var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 8); };
            window.addEventListener('scroll', onScroll, { passive: true });
            onScroll();
        }

        // Fade sections in as they scroll into view. Children of [data-stagger] follow one after another.
        document.querySelectorAll('[data-stagger]').forEach(function (group) {
            Array.prototype.forEach.call(group.children, function (child, i) {
                child.setAttribute('data-reveal', '');
                child.style.setProperty('--d', (i * 0.08) + 's');
            });
        });
        var revealTargets = document.querySelectorAll('[data-reveal], .steps');
        if ('IntersectionObserver' in window && !reduceMotion) {
            var io = new IntersectionObserver(function (entries) {
                entries.forEach(function (e) {
                    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
                });
            }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
            revealTargets.forEach(function (el) { io.observe(el); });
        } else {
            revealTargets.forEach(function (el) { el.classList.add('in'); });
        }

        // The example incident timeline plays one step at a time
        var timeline = document.querySelector('[data-timeline]');
        if (timeline) setupTimeline(timeline);

        // Docs: highlight the section being read
        var toc = document.querySelector('.docs-toc');
        if (toc && 'IntersectionObserver' in window) {
            var links = {};
            toc.querySelectorAll('a[href^="#"]').forEach(function (a) { links[a.getAttribute('href').slice(1)] = a; });
            var spy = new IntersectionObserver(function (entries) {
                entries.forEach(function (e) {
                    if (!e.isIntersecting) return;
                    Object.keys(links).forEach(function (id) { links[id].classList.toggle('active', id === e.target.id); });
                });
            }, { rootMargin: '-80px 0px -70% 0px' });
            document.querySelectorAll('.prose h2[id]').forEach(function (h) { spy.observe(h); });
        }

        // Footer year
        document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

        // Live service status (the health check needs no access code)
        var strip = document.querySelector('[data-live-status]');
        if (strip) loadStatus(strip);
    });

    function setupTimeline(root) {
        var items = Array.prototype.slice.call(root.querySelectorAll('li'));
        var replay = root.querySelector('[data-replay]');
        var timers = [];
        var GAPS = [300, 900, 1300, 1400, 1700];

        function clear() { timers.forEach(clearTimeout); timers = []; }
        function play() {
            clear();
            items.forEach(function (li) { li.classList.remove('shown', 'current'); });
            if (replay) replay.hidden = true;
            var at = 0;
            items.forEach(function (li, i) {
                at += GAPS[i] || 1200;
                timers.push(setTimeout(function () {
                    items.forEach(function (x) { x.classList.remove('current'); });
                    li.classList.add('shown');
                    if (i < items.length - 1) li.classList.add('current');
                    if (i === items.length - 1 && replay) replay.hidden = false;
                }, at));
            });
        }

        if (reduceMotion) { items.forEach(function (li) { li.classList.add('shown'); }); return; }
        if (replay) replay.addEventListener('click', play);
        if ('IntersectionObserver' in window) {
            var seen = false;
            new IntersectionObserver(function (entries, obs) {
                if (entries[0].isIntersecting && !seen) { seen = true; obs.disconnect(); play(); }
            }, { threshold: 0.3 }).observe(root);
        } else {
            play();
        }
    }

    var SERVICE_NAMES = { backend: 'API', vertex_ai: 'Gemini', mongodb: 'MongoDB Atlas', mcp_server: 'MongoDB MCP' };

    function loadStatus(strip) {
        var label = strip.querySelector('[data-status-label]');
        var dot = strip.querySelector('[data-status-dot]');
        var list = strip.querySelector('[data-status-services]');
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 60000);
        label.textContent = 'Checking the live demo... (the free server can take up to a minute to wake up)';

        fetch(API_BASE + '/api/health', { signal: controller.signal })
            .then(function (res) { return res.json(); })
            .then(function (data) {
                clearTimeout(timer);
                var overall = data.overall_status;
                var text = { online: 'All services operational', degraded: 'Some services degraded', offline: 'Service unavailable' }[overall] || 'Status unknown';
                label.textContent = text;
                label.classList.add('fade-in');
                dot.className = 'dot dot-live ' + (overall === 'online' ? 'dot-ok' : overall === 'degraded' ? 'dot-warn' : 'dot-bad');
                list.textContent = '';
                Object.keys(data.services || {}).forEach(function (key) {
                    var s = data.services[key];
                    var item = document.createElement('span');
                    var d = document.createElement('span');
                    d.className = 'dot ' + (s.status === 'online' ? 'dot-ok' : s.status === 'disabled' ? '' : s.status === 'degraded' ? 'dot-warn' : 'dot-bad');
                    item.appendChild(d);
                    item.appendChild(document.createTextNode(SERVICE_NAMES[key] || key));
                    item.title = s.message || '';
                    list.appendChild(item);
                });
            })
            .catch(function () {
                clearTimeout(timer);
                label.textContent = 'Could not reach the live demo right now.';
                dot.className = 'dot dot-bad';
            });
    }
})();
