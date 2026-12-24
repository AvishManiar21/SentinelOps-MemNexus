/* Shared behaviour for every page: theme switch, mobile menu, and the live
   service status on public pages. Loaded before page scripts. */
(function () {
    var API_BASE = (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
        ? 'http://localhost:5000'
        : 'https://sentinelops-api-xrjl.onrender.com';
    window.SENTINEL_API = API_BASE;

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

        // Footer year
        document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

        // Live service status (the health check needs no access code)
        var strip = document.querySelector('[data-live-status]');
        if (strip) loadStatus(strip);
    });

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
                dot.className = 'dot ' + (overall === 'online' ? 'dot-ok' : overall === 'degraded' ? 'dot-warn' : 'dot-bad');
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
