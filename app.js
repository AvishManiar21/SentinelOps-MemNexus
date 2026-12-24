/* SentinelOps console. Plain JavaScript, no build step.
   Everything from the server or a model is shown as text or through md(),
   which escapes before it formats, so nothing returned can run as HTML. */
(function () {
    'use strict';

    const API = window.SENTINEL_API;
    const $ = (sel, root) => (root || document).querySelector(sel);
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const store = {
        get(name, fallback) {
            try { const v = JSON.parse(localStorage.getItem(name)); return v === null ? fallback : v; } catch (e) { return fallback; }
        },
        set(name, value) { localStorage.setItem(name, JSON.stringify(value)); },
        raw(name) { return localStorage.getItem(name) || ''; }
    };

    // ------------------------------------------------------------------ helpers
    function esc(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function icon(name, cls) {
        return `<svg class="icon ${cls || ''}" aria-hidden="true"><use href="icons.svg#${name}"/></svg>`;
    }

    function safeUrl(url) {
        return /^https:\/\//i.test(url || '') ? url : '';
    }

    // The server stores UTC times; some are sent without a zone, which browsers would read as local time
    function parseTime(iso) {
        if (!iso) return NaN;
        const s = String(iso);
        return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z').getTime();
    }

    function timeAgo(iso) {
        if (!iso) return '';
        const t = parseTime(iso);
        if (isNaN(t)) return '';
        const s = Math.max(0, (Date.now() - t) / 1000);
        if (s < 45) return 'just now';
        if (s < 3600) return `${Math.round(s / 60)} min ago`;
        if (s < 86400) return `${Math.round(s / 3600)} h ago`;
        if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
        return new Date(t).toLocaleDateString();
    }

    function fullTime(iso) {
        const d = new Date(parseTime(iso));
        return isNaN(d) ? '' : d.toLocaleString();
    }

    function initials(name) {
        const parts = String(name || '?').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ');
        const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
        return letters.toUpperCase();
    }

    // Small, safe markdown: code blocks, headings, lists, bold, italics and inline code
    function md(text) {
        const src = String(text || '').replace(/\r\n/g, '\n');
        const blocks = [];
        const withoutCode = src.replace(/```[^\n]*\n([\s\S]*?)(```|$)/g, (m, code) => {
            blocks.push(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
            return `\u0000${blocks.length - 1}\u0000`;
        });

        function inline(s) {
            return esc(s)
                .replace(/`([^`]+)`/g, '<code>$1</code>')
                .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
        }

        const out = [];
        let list = null;
        let para = [];
        const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
        const flushList = () => { if (list) { out.push(`<${list.type}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.type}>`); list = null; } };

        withoutCode.split('\n').forEach(line => {
            const block = line.match(/^\u0000(\d+)\u0000$/);
            const heading = line.match(/^#{1,6}\s+(.*)$/);
            const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
            const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
            if (block) { flushPara(); flushList(); out.push(blocks[+block[1]]); }
            else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); flushList(); out.push('<hr>'); }
            else if (heading) { flushPara(); flushList(); out.push(`<h4>${inline(heading[1])}</h4>`); }
            else if (bullet || numbered) {
                flushPara();
                const type = bullet ? 'ul' : 'ol';
                if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
                list.items.push((bullet || numbered)[1]);
            } else if (!line.trim()) { flushPara(); flushList(); }
            else { flushList(); para.push(line); }
        });
        flushPara(); flushList();
        return out.join('').replace(/\u0000(\d+)\u0000/g, (m, i) => blocks[+i]);
    }

    function skeleton(rows) {
        let html = '';
        for (let i = 0; i < (rows || 4); i++) {
            html += `<div class="skeleton-row" aria-hidden="true"><span class="sk sk-pill"></span><span class="sk-lines"><span class="sk" style="width:${55 + (i * 13) % 35}%"></span><span class="sk"></span></span><span class="sk"></span></div>`;
        }
        return `<div aria-busy="true" aria-label="Loading">${html}</div>`;
    }

    function busy(btn, on) {
        btn.disabled = on;
        btn.classList.toggle('is-busy', on);
    }

    function toast(message, kind) {
        const el = document.createElement('div');
        el.className = `toast toast-${kind || 'ok'}`;
        el.innerHTML = icon(kind === 'error' ? 'alert' : 'check') + `<span>${esc(message)}</span>`;
        $('#toasts').appendChild(el);
        setTimeout(() => {
            el.classList.add('leaving');
            setTimeout(() => el.remove(), 260);
        }, kind === 'error' ? 7000 : 4000);
    }

    function setMessage(el, text, kind) {
        el.textContent = text || '';
        el.className = 'form-message' + (kind ? ` is-${kind}` : '');
    }

    function emptyState(title, body) {
        return `<div class="list-empty"><strong>${esc(title)}</strong>${esc(body || '')}</div>`;
    }

    // ------------------------------------------------------------------ modals
    let lastFocus = null;
    function openModal(id) {
        lastFocus = document.activeElement;
        const m = document.getElementById(id);
        m.classList.add('open');
        const first = m.querySelector('input:not([type=hidden]), textarea, select');
        if (first) setTimeout(() => first.focus(), 20);
    }
    function closeModal(id) {
        document.getElementById(id).classList.remove('open');
        if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    $$('.modal-backdrop').forEach(m => {
        m.addEventListener('mousedown', e => { if (e.target === m && m.id !== 'access-modal') closeModal(m.id); });
        $$('[data-close]', m).forEach(b => b.addEventListener('click', () => closeModal(m.id)));
    });

    // ------------------------------------------------------------------ API access
    let accessCode = store.raw('accessCode');

    function needAccess(message) {
        setMessage($('#access-message'), message || '', message ? 'error' : '');
        openModal('access-modal');
    }

    async function api(path, options) {
        const opts = Object.assign({}, options || {});
        opts.headers = Object.assign({ 'X-Access-Code': accessCode }, opts.headers || {});
        if (opts.json !== undefined) {
            opts.method = opts.method || 'POST';
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(opts.json);
            delete opts.json;
        }
        let res;
        try {
            res = await fetch(API + path, opts);
        } catch (err) {
            const e = new Error('Could not reach the server. The free server may be waking up; try again in a minute.');
            e.network = true;
            throw e;
        }
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 && data.code === 'access_code') {
            needAccess(accessCode ? 'That access code is no longer valid.' : '');
        }
        if (!res.ok) {
            const e = new Error(data.error || `The server returned an error (HTTP ${res.status}).`);
            e.status = res.status;
            e.data = data;
            throw e;
        }
        return data;
    }

    $('#access-form').addEventListener('submit', async e => {
        e.preventDefault();
        const candidate = $('#access-input').value.trim();
        if (!candidate) return;
        const btn = $('#access-submit');
        busy(btn, true);
        setMessage($('#access-message'), 'Checking...');
        try {
            const res = await fetch(`${API}/api/access/check`, { headers: { 'X-Access-Code': candidate } });
            if (res.ok) {
                accessCode = candidate;
                localStorage.setItem('accessCode', candidate);
                $('#access-input').value = '';
                closeModal('access-modal');
                loadAll();
            } else {
                setMessage($('#access-message'), 'That code did not work. Check it and try again.', 'error');
            }
        } catch (err) {
            setMessage($('#access-message'), 'Could not reach the server. It may be waking up; try again in a minute.', 'error');
        } finally {
            busy(btn, false);
        }
    });

    // ------------------------------------------------------------------ routing
    const VIEWS = ['overview', 'incidents', 'chat', 'runbooks', 'database'];

    function showView() {
        let name = location.hash.replace('#', '');
        if (!VIEWS.includes(name)) name = 'overview';
        VIEWS.forEach(v => { $(`#view-${v}`).hidden = v !== name; });
        $$('[data-view-link]').forEach(a => {
            const active = a.dataset.viewLink === name;
            a.classList.toggle('active', active);
            if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
        });
        const title = $(`#view-${name}`).dataset.title;
        $('#view-title').textContent = title;
        document.title = `${title} · SentinelOps`;
        document.body.classList.remove('nav-open');
        if (name === 'chat') setTimeout(() => $('#chat-input').focus(), 30);
    }
    window.addEventListener('hashchange', showView);

    $('#menu-btn').addEventListener('click', () => document.body.classList.add('nav-open'));
    $('#sidebar-scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));

    // ------------------------------------------------------------------ popovers
    function togglePopover(pop, btn, force) {
        const open = force !== undefined ? force : pop.hidden;
        $$('.topbar-actions .popover').forEach(p => { if (p !== pop) p.hidden = true; });
        pop.hidden = !open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    $('#status-btn').addEventListener('click', e => { e.stopPropagation(); togglePopover($('#status-popover'), $('#status-btn')); });
    $('#bell-btn').addEventListener('click', e => { e.stopPropagation(); togglePopover($('#bell-popover'), $('#bell-btn')); });
    document.addEventListener('click', e => {
        if (!e.target.closest('.popover')) $$('.topbar-actions .popover').forEach(p => { p.hidden = true; });
        if (!e.target.closest('#search')) $('#search-results').hidden = true;
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            $$('.popover').forEach(p => { p.hidden = true; });
            $$('.modal-backdrop.open').forEach(m => { if (m.id !== 'access-modal') closeModal(m.id); });
        }
        const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
        if (e.key === '/' && !typing) { e.preventDefault(); $('#search-input').focus(); }
    });

    // ------------------------------------------------------------------ health
    const SERVICE_NAMES = { backend: 'API server', vertex_ai: 'Gemini', mongodb: 'MongoDB Atlas', mcp_server: 'MongoDB MCP server' };
    const dotClass = s => s === 'online' ? 'dot-ok' : s === 'degraded' || s === 'starting' ? 'dot-warn' : s === 'disabled' || s === 'unknown' ? '' : 'dot-bad';

    function renderServices(list, services) {
        list.innerHTML = Object.keys(services).map(key => {
            const s = services[key];
            return `<li><span class="dot ${dotClass(s.status)}"></span><span><span class="name">${esc(SERVICE_NAMES[key] || key)}</span><span class="msg">${esc(s.message || s.status)}</span></span></li>`;
        }).join('');
    }

    async function loadHealth() {
        try {
            const res = await fetch(`${API}/api/health`);
            const data = await res.json();
            const overall = data.overall_status;
            $('#status-dot').className = 'dot ' + dotClass(overall);
            $('#status-label').textContent = { online: 'Operational', degraded: 'Degraded', offline: 'Offline' }[overall] || 'Unknown';
            $('#status-checked').textContent = 'checked ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            renderServices($('#service-list'), data.services || {});
            renderServices($('#overview-services'), data.services || {});
        } catch (err) {
            $('#status-dot').className = 'dot dot-bad';
            $('#status-label').textContent = 'Unreachable';
            const msg = '<li><span class="dot dot-bad"></span><span><span class="name">Server unreachable</span><span class="msg">It may be waking up. This retries every minute.</span></span></li>';
            $('#service-list').innerHTML = msg;
            $('#overview-services').innerHTML = msg;
        }
    }

    // ------------------------------------------------------------------ data
    const state = { incidents: [], github: false, users: [], sessions: [], runbooks: [], counts: null, incidentFilter: 'all', collection: 'sessions' };

    function setStat(id, value) {
        const el = $(id);
        if (value === null || value === undefined) { el.textContent = '–'; return; }
        if (window.SentinelMotion) window.SentinelMotion.countUp(el, value);
        else el.textContent = Number(value).toLocaleString();
    }

    // ------------------------------------------------------------------ incidents
    function incidentBadge(inc) {
        if (inc.status === 'resolved') return '<span class="badge badge-ok">Resolved</span>';
        if (inc.status === 'diagnosing') return '<span class="badge badge-info badge-live">Diagnosing</span>';
        const sev = String(inc.severity || 'open').toLowerCase();
        const cls = sev === 'critical' ? 'badge-bad' : sev === 'warning' || sev === 'high' ? 'badge-warn' : 'badge-accent';
        return `<span class="badge ${cls}">${esc(sev.charAt(0).toUpperCase() + sev.slice(1))}</span>`;
    }

    function matchesHtml(sources) {
        if (!sources || !sources.length) return '<p class="muted small">No runbooks matched.</p>';
        return '<div class="matches">' + sources.map(s => {
            const pct = Math.max(0, Math.min(100, Math.round((s.score || 0) * 100)));
            return `<div class="match"><span>${esc(s.title)}</span><span class="match-bar"><span style="width:${pct}%"></span></span><span class="match-score">${pct}%</span></div>`;
        }).join('') + '</div>';
    }

    function incidentRow(inc, open) {
        const when = inc.status === 'resolved' ? `Resolved ${timeAgo(inc.resolved_at)}` : `Opened ${timeAgo(inc.created_at)}`;
        const issueUrl = safeUrl(inc.issue_url);
        const issue = issueUrl ? `<a href="${esc(issueUrl)}" target="_blank" rel="noopener">Issue #${esc(inc.issue_number)}</a>` : '';
        const repeats = inc.repeat_alerts ? ` · ${inc.repeat_alerts} repeat alert${inc.repeat_alerts > 1 ? 's' : ''}` : '';
        const diagnosis = inc.diagnosis
            ? `<div class="md">${md(inc.diagnosis)}</div>`
            : inc.status === 'diagnosing' ? '<p class="muted">The agent is searching runbooks and writing a diagnosis. This usually takes under a minute.</p>' : '<p class="muted">No diagnosis.</p>';
        const target = safeUrl(inc.url) || (/^http:\/\//i.test(inc.url || '') ? inc.url : '');
        return `<details class="row-details"${open ? ' open' : ''}>
            <summary class="row">
                ${incidentBadge(inc)}
                <span class="row-main">
                    <span class="row-title">${esc(inc.title)}</span>
                    <span class="row-sub" style="display:block">${esc(inc.details)}</span>
                </span>
                <span class="row-meta"><span title="${esc(fullTime(inc.created_at))}">${esc(when)}</span><span>${esc(inc.source || '')}${esc(repeats)}</span></span>
            </summary>
            <div class="row-body">
                <div><h3>Diagnosis</h3>${diagnosis}</div>
                <div><h3>Runbooks matched</h3>${matchesHtml(inc.grounding_sources)}</div>
                <div class="muted small">
                    ${target ? `Monitor URL: <span class="mono">${esc(target)}</span><br>` : ''}
                    ${issue ? `GitHub: ${issue}` : state.github ? 'GitHub: no issue yet' : 'GitHub issues are not set up on this server.'}
                    ${inc.resolution ? `<br>Recovery: ${esc(inc.resolution)}` : ''}
                </div>
            </div>
        </details>`;
    }

    function renderIncidents() {
        const items = state.incidents;
        const filtered = items.filter(i => state.incidentFilter === 'all'
            || (state.incidentFilter === 'resolved' ? i.status === 'resolved' : i.status !== 'resolved'));
        $('#incident-list').innerHTML = filtered.length
            ? filtered.map((inc, i) => incidentRow(inc, i === 0 && inc.status !== 'resolved')).join('')
            : emptyState(items.length ? 'Nothing here' : 'No incidents yet',
                items.length ? 'No incidents match this filter.' : 'When a monitored service goes down, it shows up here. Send a test alert to try it.');

        const recent = items.slice(0, 5);
        $('#overview-incidents').innerHTML = recent.length
            ? recent.map(inc => `<a class="row" href="#incidents" style="color:inherit;text-decoration:none">
                    ${incidentBadge(inc)}
                    <span class="row-main"><span class="row-title">${esc(inc.title)}</span><span class="row-sub" style="display:block">${esc(inc.details)}</span></span>
                    <span class="row-meta">${esc(timeAgo(inc.created_at))}</span></a>`).join('')
            : emptyState('No incidents yet', 'Send a test alert to watch an outage get diagnosed.');

        const open = items.filter(i => i.status !== 'resolved').length;
        setStat('#stat-open', open);
        $('#stat-open-foot').textContent = items.length ? `${items.length - open} of ${items.length} recent resolved` : 'None recorded';
        const navCount = $('#nav-open-count');
        navCount.hidden = !open;
        navCount.textContent = open;
        $('#github-note').textContent = state.github ? 'New incidents open a GitHub issue.' : 'GitHub issues are not set up on this server yet.';
        renderNotifications();
    }

    let incidentTimer = null;
    let knownIncidents = null;   // incidents seen on the last load; new or changed ones get a short highlight

    function filteredIncidents() {
        return state.incidents.filter(i => state.incidentFilter === 'all'
            || (state.incidentFilter === 'resolved' ? i.status === 'resolved' : i.status !== 'resolved'));
    }
    async function loadIncidents() {
        clearTimeout(incidentTimer);
        if (knownIncidents === null) {
            $('#incident-list').innerHTML = skeleton(3);
            $('#overview-incidents').innerHTML = skeleton(3);
        }
        try {
            const data = await api('/api/incidents');
            state.incidents = data.incidents || [];
            state.github = !!data.github_issues;
            // Keep open rows open across refreshes
            const openIds = new Set($$('#incident-list details[open] .row-title').map(el => el.textContent));
            renderIncidents();
            if (knownIncidents) {
                const shown = filteredIncidents();
                $$('#incident-list details').forEach((d, i) => {
                    const inc = shown[i];
                    if (inc && !knownIncidents.has(`${inc._id}:${inc.status}`)) d.classList.add('is-new');
                });
            }
            knownIncidents = new Set(state.incidents.map(i => `${i._id}:${i.status}`));
            if (openIds.size) $$('#incident-list details').forEach(d => { d.open = openIds.has($('.row-title', d).textContent); });
            const busy = state.incidents.some(i => i.status === 'diagnosing');
            incidentTimer = setTimeout(loadIncidents, busy ? 4000 : 30000);
        } catch (err) {
            if (err.status !== 401) $('#incident-list').innerHTML = emptyState('Could not load incidents', err.message);
            incidentTimer = setTimeout(loadIncidents, 20000);
        }
    }

    $$('[data-filter]').forEach(b => b.addEventListener('click', () => {
        $$('[data-filter]').forEach(x => x.classList.toggle('active', x === b));
        state.incidentFilter = b.dataset.filter;
        renderIncidents();
    }));
    $('#incidents-refresh').addEventListener('click', async () => {
        busy($('#incidents-refresh'), true);
        await loadIncidents();
        busy($('#incidents-refresh'), false);
    });

    async function sendTestAlert(status, btn) {
        busy(btn, true);
        try {
            const data = await api('/api/incidents/test', { json: { status } });
            const text = {
                created: 'Test alert sent. The diagnosis will appear in under a minute.',
                duplicate: 'That test incident is already open, so no new one was made.',
                resolved: 'Recovery sent. The test incident is resolved.',
                ignored: 'There is no open test incident to resolve.'
            }[data.action] || 'Alert sent.';
            toast(text, data.action === 'ignored' ? 'error' : 'ok');
            if (status === 'down' && location.hash !== '#incidents') location.hash = '#incidents';
            loadIncidents();
        } catch (err) {
            toast(err.message, 'error');
        } finally {
            busy(btn, false);
        }
    }
    $$('[data-action="test-down"]').forEach(b => b.addEventListener('click', () => sendTestAlert('down', b)));
    $$('[data-action="test-up"]').forEach(b => b.addEventListener('click', () => sendTestAlert('up', b)));

    $('#webhook-url').textContent = `${API}/api/webhook/alert?secret=YOUR_WEBHOOK_SECRET`;
    $$('[data-copy]').forEach(b => b.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText($(b.dataset.copy).textContent);
            toast('Copied.');
        } catch (e) {
            toast('Could not copy. Select the text and copy it yourself.', 'error');
        }
    }));

    // ------------------------------------------------------------------ notifications
    let readIds = new Set(store.get('readNotifications', []));
    function incidentKey(inc) { return `${inc._id || inc.created_at}:${inc.status === 'resolved' ? 'r' : 'o'}`; }

    function renderNotifications() {
        const items = state.incidents.slice(0, 10);
        const unread = items.filter(i => !readIds.has(incidentKey(i)));
        $('#bell-dot').hidden = !unread.length;
        $('#bell-btn').setAttribute('aria-label', unread.length ? `Notifications, ${unread.length} unread` : 'Notifications');
        $('#bell-list').innerHTML = items.length ? items.map(inc => `
            <a class="search-item" href="#incidents" style="text-decoration:none">
                <span class="title">${readIds.has(incidentKey(inc)) ? '' : '<span class="dot dot-bad" style="display:inline-block;margin-right:6px"></span>'}${esc(inc.title)}</span>
                <span class="preview">${esc(inc.status === 'resolved' ? 'Resolved' : inc.status === 'diagnosing' ? 'Being diagnosed' : 'Open')} · ${esc(timeAgo(inc.created_at))}</span>
            </a>`).join('') : '<div class="search-empty">No notifications. Incidents show up here.</div>';
    }
    $('#mark-read').addEventListener('click', () => {
        state.incidents.forEach(i => readIds.add(incidentKey(i)));
        store.set('readNotifications', Array.from(readIds).slice(-200));
        renderNotifications();
    });

    // ------------------------------------------------------------------ runbooks and database
    function uniqueRunbooks(docs) {
        const seen = new Map();
        docs.forEach(d => { if (d.title && !seen.has(d.title)) seen.set(d.title, d); });
        return Array.from(seen.values());
    }

    function renderRunbooks() {
        const q = $('#runbook-filter').value.trim().toLowerCase();
        const list = state.runbooks.filter(r => !q || (r.title + ' ' + r.content).toLowerCase().includes(q));
        $('#runbook-count').textContent = q ? `${list.length} of ${state.runbooks.length}` : `${state.runbooks.length} runbooks`;
        $('#runbook-list').innerHTML = list.length ? list.map(r => `
            <details class="row-details">
                <summary class="row" style="grid-template-columns:auto 1fr auto">
                    ${icon('book')}
                    <span class="row-main"><span class="row-title">${esc(r.title)}</span>
                    <span class="row-sub" style="display:block">${esc(String(r.content || '').slice(0, 160))}${String(r.content || '').length > 160 ? '...' : ''}</span></span>
                    <span class="row-meta">${esc(r.embedding_model || '')}</span>
                </summary>
                <div class="row-body"><div class="md">${md(r.content)}</div></div>
            </details>`).join('')
            : emptyState(q ? 'No matches' : 'No runbooks yet', q ? 'Try a different word.' : 'Add a runbook to give the agent something to search.');
    }
    $('#runbook-filter').addEventListener('input', renderRunbooks);

    function renderDatabase() {
        const el = $('#db-list');
        if (state.collection === 'users') {
            el.innerHTML = state.users.length ? state.users.map(u => `
                <details class="row-details">
                    <summary class="row">
                        <span class="avatar">${esc(initials(u.username || u.user_id))}</span>
                        <span class="row-main"><span class="row-title">${esc(u.username || u.user_id)}</span>
                        <span class="row-sub" style="display:block">${esc(u.project_role || u.ai_synthesis_summary || '')}</span></span>
                        <span class="row-meta"><span title="${esc(fullTime(u.last_active))}">${esc(timeAgo(u.last_active))}</span></span>
                    </summary>
                    <div class="row-body">
                        ${u.ai_synthesis_summary ? `<div><h3>Memory summary</h3><p>${esc(u.ai_synthesis_summary)}</p></div>` : ''}
                        <div><h3>Document</h3><pre class="json">${esc(JSON.stringify(u, null, 2))}</pre></div>
                    </div>
                </details>`).join('') : emptyState('No profiles yet', 'A profile is made after the first chat.');
        } else {
            el.innerHTML = state.sessions.length ? state.sessions.map(s => `
                <details class="row-details">
                    <summary class="row">
                        <span class="avatar">${esc(initials(s.user_id))}</span>
                        <span class="row-main"><span class="row-title">${esc(String(s.user_message || '').slice(0, 140))}</span>
                        <span class="row-sub" style="display:block">${esc(s.user_id)}</span></span>
                        <span class="row-meta"><span title="${esc(fullTime(s.timestamp))}">${esc(timeAgo(s.timestamp))}</span></span>
                    </summary>
                    <div class="row-body">
                        <div><h3>Question</h3><p style="white-space:pre-wrap">${esc(s.user_message)}</p></div>
                        <div><h3>Answer</h3><div class="md">${md(s.agent_response)}</div></div>
                    </div>
                </details>`).join('') : emptyState('No chats yet', 'Chats are saved here after the agent answers.');
        }
    }
    $$('[data-collection]').forEach(b => b.addEventListener('click', () => {
        $$('[data-collection]').forEach(x => x.classList.toggle('active', x === b));
        state.collection = b.dataset.collection;
        renderDatabase();
    }));

    async function loadCollections() {
        if (!state.runbooks.length) {
            $('#runbook-list').innerHTML = skeleton(6);
            $('#db-list').innerHTML = skeleton(5);
        }
        try {
            const data = await api('/api/db/collections');
            state.users = data.users || [];
            state.sessions = data.sessions || [];
            state.runbooks = uniqueRunbooks(data.knowledge_vectors || []);
            state.counts = data.counts || null;
            setStat('#stat-runbooks', state.runbooks.length);
            setStat('#stat-sessions', state.counts ? state.counts.sessions : state.sessions.length);
            setStat('#stat-users', state.counts ? state.counts.users : state.users.length);
            renderRunbooks();
            renderDatabase();
        } catch (err) {
            if (err.status === 401) return;
            $('#runbook-list').innerHTML = emptyState('Could not load runbooks', err.message);
            $('#db-list').innerHTML = emptyState('Could not load records', err.message);
        }
    }
    $('#db-refresh').addEventListener('click', async () => {
        busy($('#db-refresh'), true);
        await loadCollections();
        busy($('#db-refresh'), false);
    });

    // ------------------------------------------------------------------ add runbook
    $$('[data-action="add-runbook"]').forEach(b => b.addEventListener('click', () => {
        setMessage($('#runbook-message'), '');
        openModal('runbook-modal');
    }));
    $('#runbook-body').addEventListener('input', () => {
        const n = $('#runbook-body').value.length;
        $('#runbook-chars').textContent = `${n.toLocaleString()} character${n === 1 ? '' : 's'}`;
    });
    $('#runbook-form').addEventListener('submit', async e => {
        e.preventDefault();
        const title = $('#runbook-name').value.trim();
        const content = $('#runbook-body').value.trim();
        if (!title || !content) return;
        if (content.length < 40) { setMessage($('#runbook-message'), 'Add a bit more detail: at least a few sentences.', 'error'); return; }
        const btn = $('#runbook-submit');
        busy(btn, true);
        setMessage($('#runbook-message'), 'Embedding and saving...');
        try {
            await api('/api/runbook/ingest', { json: { title, content } });
            $('#runbook-form').reset();
            $('#runbook-chars').textContent = '0 characters';
            closeModal('runbook-modal');
            toast(`Added "${title}". The agent can search it now.`);
            loadCollections();
        } catch (err) {
            setMessage($('#runbook-message'), err.message, 'error');
        } finally {
            busy(btn, false);
        }
    });

    // ------------------------------------------------------------------ profile
    let profileId = store.raw('userId') || 'AvishManiar21';
    function showProfile() {
        $('#profile-id').textContent = profileId;
        $('#profile-avatar').textContent = initials(profileId);
    }
    $('#profile-btn').addEventListener('click', () => { $('#profile-input').value = profileId; openModal('profile-modal'); });
    $('#profile-form').addEventListener('submit', e => {
        e.preventDefault();
        const v = $('#profile-input').value.trim();
        if (!v) return;
        profileId = v;
        localStorage.setItem('userId', v);
        showProfile();
        closeModal('profile-modal');
        toast(`Chats are now saved as ${v}.`);
    });

    // ------------------------------------------------------------------ models and own keys
    const DEFAULT_MODEL = 'server:gemini-4-hydrogen';
    const PROVIDER_NAMES = { server: 'Demo', anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };
    const KEY_HINTS = {
        anthropic: 'Create one at console.anthropic.com under API keys. Starts with sk-ant-.',
        openai: 'Create one at platform.openai.com under API keys. Starts with sk-.',
        gemini: 'Create one at aistudio.google.com under Get API key.'
    };
    const PREFERRED_MODELS = {
        gemini: ['gemini-4-hydrogen', 'gemini-3.5-flash'],
        anthropic: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5'],
        openai: []
    };
    let providerKeys = store.get('providerKeys', {});
    let providerModels = store.get('providerModels', {});
    const modelNames = { 'gemini-4-hydrogen': 'Gemini 4 Hydrogen', 'gemini-3.5-flash': 'Gemini 3.5 Flash' };
    const modelSelect = $('#model-select');

    function splitModel(value) {
        const v = value || DEFAULT_MODEL;
        const i = v.indexOf(':');
        return i === -1 ? { provider: 'server', model: v } : { provider: v.slice(0, i), model: v.slice(i + 1) };
    }
    function modelName(id) {
        return modelNames[id] || String(id || '').split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }

    function buildModelOptions(selected) {
        $$('optgroup[data-provider]', modelSelect).forEach(g => g.remove());
        Object.keys(providerModels).forEach(provider => {
            const models = providerModels[provider] || [];
            if (!providerKeys[provider] || !models.length) return;
            const group = document.createElement('optgroup');
            group.label = `Your ${PROVIDER_NAMES[provider]} key`;
            group.dataset.provider = provider;
            models.forEach(m => {
                modelNames[m.id] = m.name;
                const opt = document.createElement('option');
                opt.value = `${provider}:${m.id}`;
                opt.textContent = m.name;
                group.appendChild(opt);
            });
            modelSelect.appendChild(group);
        });
        let want = selected || store.raw('selectedModel') || DEFAULT_MODEL;
        if (want.indexOf(':') === -1) want = `server:${want}`;
        modelSelect.value = Array.from(modelSelect.options).some(o => o.value === want) ? want : DEFAULT_MODEL;
        const saved = Object.keys(providerKeys).filter(p => providerKeys[p]);
        $('#keys-btn').lastChild.textContent = saved.length ? 'Manage keys' : 'Use your own key';
    }
    modelSelect.addEventListener('change', () => {
        localStorage.setItem('selectedModel', modelSelect.value);
        logActivity(`Model set to ${modelName(splitModel(modelSelect.value).model)}`);
    });

    function refreshKeyForm() {
        const provider = $('#keys-provider').value;
        const key = providerKeys[provider];
        $('#keys-hint').textContent = KEY_HINTS[provider];
        $('#keys-input').value = '';
        $('#keys-input').placeholder = key ? `Saved key ending in ${key.slice(-4)}. Paste a new one to replace it.` : 'Paste your API key';
        $('#keys-remove').hidden = !key;
        const saved = Object.keys(providerKeys).filter(p => providerKeys[p]);
        $('#keys-saved').textContent = saved.length
            ? 'Saved in this browser: ' + saved.map(p => `${PROVIDER_NAMES[p]} (${(providerModels[p] || []).length} models)`).join(', ')
            : '';
    }
    $('#keys-btn').addEventListener('click', () => { setMessage($('#keys-message'), ''); refreshKeyForm(); openModal('keys-modal'); });
    $('#keys-provider').addEventListener('change', () => { setMessage($('#keys-message'), ''); refreshKeyForm(); });
    $('#keys-remove').addEventListener('click', () => {
        const provider = $('#keys-provider').value;
        delete providerKeys[provider];
        delete providerModels[provider];
        store.set('providerKeys', providerKeys);
        store.set('providerModels', providerModels);
        buildModelOptions();
        refreshKeyForm();
        setMessage($('#keys-message'), `${PROVIDER_NAMES[provider]} key removed from this browser.`, 'ok');
    });
    $('#keys-form').addEventListener('submit', async e => {
        e.preventDefault();
        const provider = $('#keys-provider').value;
        const key = $('#keys-input').value.trim() || providerKeys[provider];
        if (!key) { setMessage($('#keys-message'), 'Paste a key first.', 'error'); return; }
        const btn = $('#keys-submit');
        busy(btn, true);
        setMessage($('#keys-message'), `Checking the key with ${PROVIDER_NAMES[provider]}...`);
        try {
            const data = await api('/api/models', { json: { provider }, headers: { 'X-Provider-Key': key } });
            if (!data.models || !data.models.length) throw new Error('That key works, but it has no chat models available.');
            providerKeys[provider] = key;
            providerModels[provider] = data.models;
            store.set('providerKeys', providerKeys);
            store.set('providerModels', providerModels);
            const ids = data.models.map(m => m.id);
            const prefer = (PREFERRED_MODELS[provider] || []).find(id => ids.includes(id)) || ids[0];
            buildModelOptions(`${provider}:${prefer}`);
            localStorage.setItem('selectedModel', modelSelect.value);
            refreshKeyForm();
            setMessage($('#keys-message'), `Key works. Added ${data.models.length} models and selected ${modelName(prefer)}.`, 'ok');
            logActivity(`Added ${data.models.length} ${PROVIDER_NAMES[provider]} models`, 'ok');
        } catch (err) {
            setMessage($('#keys-message'), err.message, 'error');
        } finally {
            busy(btn, false);
        }
    });

    // ------------------------------------------------------------------ activity log
    function logActivity(text, kind) {
        const log = $('#activity-log');
        const empty = $('.activity-empty', log);
        if (empty) empty.remove();
        const li = document.createElement('li');
        const time = document.createElement('time');
        time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
        const span = document.createElement('span');
        span.textContent = text;
        if (kind) span.className = `is-${kind}`;
        li.append(time, span);
        log.appendChild(li);
        log.scrollTop = log.scrollHeight;
    }
    function resetActivity() {
        $('#activity-log').innerHTML = '<li class="activity-empty">Tool calls and searches show up here while the agent works.</li>';
    }
    $('#activity-clear').addEventListener('click', resetActivity);

    function logTraces(traces) {
        (traces || []).forEach(raw => {
            const line = String(raw).replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} \[[A-Z]+\] /, '').trim();
            if (!line) return;
            const lower = line.toLowerCase();
            const kind = lower.includes('error') || lower.includes('failed') ? 'error'
                : lower.includes('tool triggered') || lower.includes('mcp') ? 'tool'
                : lower.includes('success') || lower.includes('complete') ? 'ok' : '';
            logActivity(line.length > 300 ? line.slice(0, 300) + '...' : line, kind);
        });
    }

    // ------------------------------------------------------------------ chat
    const chatInput = $('#chat-input');
    const messages = $('#chat-messages');
    let sending = false;

    function scrollChat() { const s = $('#chat-scroll'); s.scrollTop = s.scrollHeight; }

    function addUserMessage(text) {
        $('#chat-empty').hidden = true;
        const el = document.createElement('div');
        el.className = 'msg msg-user';
        const bubble = document.createElement('div');
        bubble.className = 'bubble';
        bubble.textContent = text;
        el.appendChild(bubble);
        messages.appendChild(el);
        scrollChat();
    }

    function addAgentMessage(opts) {
        const el = document.createElement('div');
        el.className = 'msg msg-agent' + (opts.error ? ' msg-error' : '');
        const head = `<div class="msg-head"><span class="avatar">SO</span><span>${esc(opts.model ? modelName(opts.model) : 'SentinelOps')}</span></div>`;
        let body;
        if (opts.pending) body = '<div class="typing" role="status"><span class="dots"><span></span><span></span><span></span></span><span class="typing-label">Searching the runbooks</span></div>';
        else body = `<div class="md">${opts.error ? `<p>${esc(opts.text)}</p>` : md(opts.text)}</div>`;
        const sources = opts.sources && opts.sources.length
            ? `<div class="sources"><span class="sources-head">Runbooks used</span>${matchesHtml(opts.sources)}</div>` : '';
        el.innerHTML = head + body + sources;
        messages.appendChild(el);
        scrollChat();
        return el;
    }

    function autosize() {
        chatInput.style.height = 'auto';
        chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
    }
    chatInput.addEventListener('input', autosize);
    chatInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChat(); }
    });
    $('#chat-form').addEventListener('submit', e => { e.preventDefault(); sendChat(); });
    $$('.suggestion').forEach(b => b.addEventListener('click', () => { chatInput.value = b.textContent; autosize(); sendChat(); }));

    async function sendChat() {
        const text = chatInput.value.trim();
        if (!text || sending) return;
        const sel = splitModel(modelSelect.value);
        if (sel.provider !== 'server' && !providerKeys[sel.provider]) {
            toast(`No ${PROVIDER_NAMES[sel.provider]} key is saved. Add it under "Use your own key".`, 'error');
            return;
        }
        sending = true;
        $('#chat-send').disabled = true;
        addUserMessage(text);
        chatInput.value = '';
        autosize();
        const pending = addAgentMessage({ pending: true, model: sel.model });
        const steps = ['Searching the runbooks', 'Reading the closest matches', 'Writing the answer'];
        let step = 0;
        const stepTimer = setInterval(() => {
            const label = $('.typing-label', pending);
            if (label && step < steps.length - 1) label.textContent = steps[++step];
        }, 2600);
        logActivity(`Question sent to ${modelName(sel.model)}`);

        const headers = {};
        if (sel.provider !== 'server') headers['X-Provider-Key'] = providerKeys[sel.provider];
        try {
            const data = await api('/api/chat', {
                headers,
                json: { message: text, user_id: profileId, model: sel.model, provider: sel.provider }
            });
            pending.remove();
            addAgentMessage({ text: data.response || 'The model returned an empty answer.', model: data.model_used || sel.model, sources: data.grounding_sources });
            logTraces(data.traces);
            logActivity('Answer received', 'ok');
            loadCollections();
        } catch (err) {
            pending.remove();
            addAgentMessage({ text: err.message, error: true, model: sel.model });
            if (err.data) logTraces(err.data.traces);
            logActivity(err.message, 'error');
        } finally {
            clearInterval(stepTimer);
            sending = false;
            $('#chat-send').disabled = false;
            chatInput.focus();
        }
    }

    // ------------------------------------------------------------------ search
    const searchInput = $('#search-input');
    const searchBox = $('#search-results');
    let searchItems = [];
    let searchIndex = -1;

    function runSearch() {
        const q = searchInput.value.trim().toLowerCase();
        if (q.length < 2) { searchBox.hidden = true; return; }
        const has = s => String(s || '').toLowerCase().includes(q);
        const groups = [
            { name: 'Runbooks', view: 'runbooks', items: state.runbooks.filter(r => has(r.title) || has(r.content)).slice(0, 5).map(r => ({ title: r.title, preview: r.content })) },
            { name: 'Incidents', view: 'incidents', items: state.incidents.filter(i => has(i.title) || has(i.details)).slice(0, 3).map(i => ({ title: i.title, preview: i.details })) },
            { name: 'Chats', view: 'database', items: state.sessions.filter(s => has(s.user_message) || has(s.agent_response)).slice(0, 4).map(s => ({ title: s.user_message, preview: s.user_id + ' · ' + timeAgo(s.timestamp) })) },
            { name: 'Profiles', view: 'database', items: state.users.filter(u => has(u.username) || has(u.user_id) || has(u.ai_synthesis_summary)).slice(0, 3).map(u => ({ title: u.username || u.user_id, preview: u.project_role || '', collection: 'users' })) }
        ].filter(g => g.items.length);

        searchItems = [];
        searchBox.innerHTML = groups.length ? groups.map(g => `<div class="search-group">${esc(g.name)}</div>` + g.items.map(item => {
            searchItems.push({ view: g.view, title: item.title, collection: item.collection });
            return `<button type="button" class="search-item" role="option" data-i="${searchItems.length - 1}"><span class="title">${esc(String(item.title).slice(0, 120))}</span><span class="preview">${esc(String(item.preview || '').slice(0, 140))}</span></button>`;
        }).join('')).join('') : `<div class="search-empty">Nothing found for "${esc(q)}".</div>`;
        searchIndex = -1;
        searchBox.hidden = false;
        $$('.search-item', searchBox).forEach(b => b.addEventListener('click', () => openResult(+b.dataset.i)));
    }

    function openResult(i) {
        const item = searchItems[i];
        if (!item) return;
        searchBox.hidden = true;
        searchInput.value = '';
        if (item.view === 'runbooks') { $('#runbook-filter').value = item.title; renderRunbooks(); }
        if (item.view === 'database') {
            const col = item.collection || 'sessions';
            $$('[data-collection]').forEach(x => x.classList.toggle('active', x.dataset.collection === col));
            state.collection = col;
            renderDatabase();
        }
        location.hash = '#' + item.view;
        setTimeout(() => {
            const match = $$(`#view-${item.view} .row-title`).find(el => el.textContent.trim() === String(item.title).slice(0, 140).trim());
            const details = match && match.closest('details');
            if (details) { details.open = true; details.scrollIntoView({ block: 'center' }); }
        }, 60);
    }

    searchInput.addEventListener('input', runSearch);
    searchInput.addEventListener('focus', runSearch);
    searchInput.addEventListener('keydown', e => {
        const buttons = $$('.search-item', searchBox);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!buttons.length) return;
            searchIndex = (searchIndex + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
            buttons.forEach((b, i) => b.classList.toggle('active', i === searchIndex));
            buttons[searchIndex].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
            e.preventDefault();
            openResult(searchIndex >= 0 ? searchIndex : 0);
        } else if (e.key === 'Escape') {
            searchBox.hidden = true;
            searchInput.blur();
        }
    });

    // ------------------------------------------------------------------ start
    function loadAll() {
        loadIncidents();
        loadCollections();
    }

    showView();
    showProfile();
    buildModelOptions();
    resetActivity();
    const healthPlaceholder = Array(4).fill('<li aria-hidden="true"><span class="dot"></span><span class="sk-lines"><span class="sk" style="width:40%"></span><span class="sk" style="width:65%"></span></span></li>').join('');
    $('#overview-services').innerHTML = healthPlaceholder;
    $('#service-list').innerHTML = healthPlaceholder;
    loadHealth();
    setInterval(loadHealth, 60000);
    if (accessCode) loadAll(); else needAccess('');
})();
