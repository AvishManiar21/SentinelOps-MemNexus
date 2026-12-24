/* ==============================================================================
   SentinelOps Frontend Controller Integration
   Bridges the Obsidian SRE Console dynamically to the live Python Flask API
   ============================================================================== */

document.addEventListener('DOMContentLoaded', () => {
    // Automatically resolve API base URL (local dev or production Cloud Run deployment)
    const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? 'http://localhost:5000'
        : 'https://sentinelops-api-xrjl.onrender.com';

    // ---------------------------------------------------------
    // Access code: every API call sends X-Access-Code
    // ---------------------------------------------------------
    const accessGate = document.getElementById('access-gate');
    const accessForm = document.getElementById('access-form');
    const accessInput = document.getElementById('access-input');
    const accessError = document.getElementById('access-error');
    let accessCode = localStorage.getItem('accessCode') || '';

    function showAccessGate(message) {
        if (!accessGate) return;
        accessGate.style.display = 'flex';
        if (accessError) accessError.textContent = message || '';
        if (accessInput) accessInput.focus();
    }

    async function apiFetch(url, options = {}) {
        const headers = Object.assign({}, options.headers || {}, { 'X-Access-Code': accessCode });
        const res = await fetch(url, Object.assign({}, options, { headers }));
        if (res.status === 401 && url.indexOf('/api/webhook/') === -1) {
            // Only the server's own access check opens the gate; a rejected AI key is a different 401
            const body = await res.clone().json().catch(() => ({}));
            if (body.code === 'access_code') showAccessGate(accessCode ? 'That access code did not work.' : '');
        } else if (res.status === 429) {
            const body = await res.clone().json().catch(() => ({}));
            if (typeof logTerminalLine === 'function') logTerminalLine(body.error || 'Rate limited', 'error');
        }
        return res;
    }

    if (accessForm) {
        accessForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const candidate = (accessInput.value || '').trim();
            if (!candidate) return;
            try {
                const res = await fetch(`${API_BASE}/api/access/check`, { headers: { 'X-Access-Code': candidate } });
                if (res.ok) {
                    accessCode = candidate;
                    localStorage.setItem('accessCode', candidate);
                    accessGate.style.display = 'none';
                    accessInput.value = '';
                    if (typeof fetchDatabaseCollections === 'function') fetchDatabaseCollections();
                    if (typeof refreshIncidents === 'function') refreshIncidents();
                } else {
                    accessError.textContent = 'That access code did not work.';
                }
            } catch (err) {
                accessError.textContent = 'Could not reach the server. It may be waking up; try again in a minute.';
            }
        });
    }
    if (!accessCode) showAccessGate();

    function escapeHtml(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ---------------------------------------------------------
    // 0. Sidebar Toggle (Hamburger Menu)
    // ---------------------------------------------------------
    const sidebarToggle = document.getElementById('sidebar-toggle');
    const sidebar = document.getElementById('sidebar');
    const body = document.body;

    // Load sidebar state from localStorage
    const savedSidebarState = localStorage.getItem('sidebarState') || 'expanded';
    body.setAttribute('data-sidebar', savedSidebarState);

    // Update hamburger menu active state based on sidebar state
    if (savedSidebarState === 'collapsed') {
        sidebarToggle.classList.add('active');
    }

    // Toggle sidebar on hamburger click
    sidebarToggle.addEventListener('click', () => {
        const currentState = body.getAttribute('data-sidebar');
        const newState = currentState === 'expanded' ? 'collapsed' : 'expanded';

        // Update state
        body.setAttribute('data-sidebar', newState);
        sidebarToggle.classList.toggle('active');

        // Save to localStorage
        localStorage.setItem('sidebarState', newState);

        // Log for debugging
        console.log('Sidebar toggled:', newState);
    });

    // Close sidebar on overlay click (mobile)
    document.addEventListener('click', (e) => {
        if (e.target.classList.contains('sidebar-overlay')) {
            body.setAttribute('data-sidebar', 'collapsed');
            sidebarToggle.classList.add('active');
            localStorage.setItem('sidebarState', 'collapsed');
        }
    });

    // ---------------------------------------------------------
    // 0.5. Global Search Functionality - Content Search + Commands + Suggestions
    // ---------------------------------------------------------
    const globalSearch = document.getElementById('global-search');
    const searchResults = document.getElementById('search-results');
    const searchResultsBody = document.getElementById('search-results-body');
    const searchResultsTitle = document.getElementById('search-results-title');
    const searchResultsCount = document.getElementById('search-results-count');

    let searchHistory = JSON.parse(localStorage.getItem('searchHistory') || '[]');

    // Commands palette
    const commands = [
        { name: 'Show Latest Incidents', action: () => switchTab('incident-command'), keywords: ['incident', 'alert', 'show'] },
        { name: 'Open Chat', action: () => switchTab('diagnostic-chat'), keywords: ['chat', 'talk', 'diagnose'] },
        { name: 'View Database', action: () => switchTab('memory-core'), keywords: ['database', 'mongodb', 'memory'] },
        { name: 'Upload Runbook', action: () => switchTab('runbook-ingester'), keywords: ['runbook', 'upload', 'ingest'] },
        { name: 'Clear Chat History', action: () => { document.getElementById('chat-messages-container').innerHTML = ''; }, keywords: ['clear', 'reset', 'delete'] }
    ];

    async function searchContent(query) {
        const results = [];
        const queryLower = query.toLowerCase();

        try {
            // Fetch database collections
            const res = await apiFetch(`${API_BASE}/api/db/collections`);
            if (res.ok) {
                const data = await res.json();

                // Search in sessions (chat history)
                if (data.sessions) {
                    data.sessions.forEach(session => {
                        const userMsg = (session.user_message || '').toLowerCase();
                        const agentResp = (session.agent_response || '').toLowerCase();

                        if (userMsg.includes(queryLower) || agentResp.includes(queryLower)) {
                            results.push({
                                type: 'chat',
                                title: `Chat: ${session.user_message?.substring(0, 50) || 'Conversation'}...`,
                                preview: session.agent_response?.substring(0, 120) || '',
                                action: () => switchTab('diagnostic-chat')
                            });
                        }
                    });
                }

                // Search in runbooks (knowledge vectors)
                if (data.knowledge_vectors) {
                    data.knowledge_vectors.forEach(doc => {
                        const title = (doc.title || '').toLowerCase();
                        const content = (doc.content || '').toLowerCase();

                        if (title.includes(queryLower) || content.includes(queryLower)) {
                            results.push({
                                type: 'runbook',
                                title: `Runbook: ${doc.title || 'Document'}`,
                                preview: doc.content?.substring(0, 120) || '',
                                action: () => switchTab('memory-core')
                            });
                        }
                    });
                }

                // Search in users
                if (data.users) {
                    data.users.forEach(user => {
                        const username = (user.username || user.user_id || '').toLowerCase();

                        if (username.includes(queryLower)) {
                            results.push({
                                type: 'user',
                                title: `User: ${user.username || user.user_id}`,
                                preview: user.ai_synthesis_summary || user.project_role || '',
                                action: () => switchTab('memory-core')
                            });
                        }
                    });
                }
            }
        } catch (err) {
            console.error('Search error:', err);
        }

        // Search commands
        commands.forEach(cmd => {
            if (cmd.keywords.some(k => queryLower.includes(k)) || cmd.name.toLowerCase().includes(queryLower)) {
                results.push({
                    type: 'command',
                    title: `Command: ${cmd.name}`,
                    preview: `Execute this action`,
                    action: cmd.action
                });
            }
        });

        return results.slice(0, 10); // Limit to 10 results
    }

    function displaySearchResults(results, query) {
        if (results.length === 0) {
            searchResultsBody.innerHTML = '<div class="search-no-results">No results found. Try different keywords.</div>';
            searchResultsTitle.textContent = 'No Results';
            searchResultsCount.textContent = '';
        } else {
            searchResultsTitle.textContent = 'Search Results';
            searchResultsCount.textContent = `${results.length} found`;

            searchResultsBody.innerHTML = results.map(result => `
                <div class="search-result-item" data-action="${result.type}">
                    <div class="search-result-title">
                        <span class="search-result-type">${result.type}</span>
                        ${result.title}
                    </div>
                    ${result.preview ? `<div class="search-result-preview">${result.preview}</div>` : ''}
                </div>
            `).join('');

            // Add click handlers
            document.querySelectorAll('.search-result-item').forEach((item, index) => {
                item.addEventListener('click', () => {
                    results[index].action();
                    searchResults.style.display = 'none';
                    globalSearch.value = '';

                    // Save to history
                    if (!searchHistory.includes(query)) {
                        searchHistory.unshift(query);
                        searchHistory = searchHistory.slice(0, 10);
                        localStorage.setItem('searchHistory', JSON.stringify(searchHistory));
                    }
                });
            });
        }

        searchResults.style.display = 'block';
    }

    function showSuggestions() {
        const suggestions = [
            { type: 'recent', title: 'Recent Searches', items: searchHistory },
            { type: 'suggestion', title: 'Popular Searches', items: ['incident alerts', 'chat history', 'mongodb users', 'upload runbook'] }
        ];

        let html = '';
        suggestions.forEach(section => {
            if (section.items.length > 0) {
                html += `<div class="search-suggestions-section">
                    <div class="search-result-title" style="padding: var(--space-sm) var(--space-lg); background: var(--bg-dark);">
                        ${section.title}
                    </div>`;
                section.items.forEach(item => {
                    html += `<div class="search-result-item search-suggestion" data-query="${item}">
                        <div class="search-result-preview">${item}</div>
                    </div>`;
                });
                html += '</div>';
            }
        });

        if (html) {
            searchResultsTitle.textContent = 'Search Suggestions';
            searchResultsCount.textContent = '';
            searchResultsBody.innerHTML = html;

            document.querySelectorAll('.search-suggestion').forEach(item => {
                item.addEventListener('click', () => {
                    const query = item.dataset.query;
                    globalSearch.value = query;
                    performSearch(query);
                });
            });

            searchResults.style.display = 'block';
        }
    }

    async function performSearch(query) {
        const results = await searchContent(query);
        displaySearchResults(results, query);
    }

    if (globalSearch) {
        // Show suggestions on focus
        globalSearch.addEventListener('focus', () => {
            if (!globalSearch.value.trim()) {
                showSuggestions();
            }
        });

        // Live search as you type
        let searchTimeout;
        globalSearch.addEventListener('input', (e) => {
            clearTimeout(searchTimeout);
            const query = e.target.value.trim();

            if (query.length >= 2) {
                searchTimeout = setTimeout(() => {
                    performSearch(query);
                }, 300);
            } else if (query.length === 0) {
                showSuggestions();
            } else {
                searchResults.style.display = 'none';
            }
        });

        // Keep existing Enter key behavior
        globalSearch.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                const query = globalSearch.value.trim();
                const queryLower = query.toLowerCase();
                if (!query) return;

                console.log('Search query:', query);

                // Search keywords for different sections
                const incidentKeywords = ['incident', 'alert', 'cpu', 'latency', 'error', 'spike', 'critical', 'warning'];
                const chatKeywords = ['chat', 'diagnose', 'diagnosis', 'sre', 'agent', 'gemini', 'ask', 'help'];
                const dbKeywords = ['database', 'mongodb', 'memory', 'collection', 'user', 'session', 'vector', 'db'];
                const runbookKeywords = ['runbook', 'manual', 'wiki', 'guide', 'document', 'ingest', 'upload', 'embed'];

                // Determine which tab to navigate to
                let targetTab = null;
                let shouldPopulateChat = false;

                if (incidentKeywords.some(keyword => queryLower.includes(keyword))) {
                    targetTab = 'incident-command';
                } else if (chatKeywords.some(keyword => queryLower.includes(keyword))) {
                    targetTab = 'diagnostic-chat';
                    shouldPopulateChat = true;
                } else if (dbKeywords.some(keyword => queryLower.includes(keyword))) {
                    targetTab = 'memory-core';
                } else if (runbookKeywords.some(keyword => queryLower.includes(keyword))) {
                    targetTab = 'runbook-ingester';
                } else {
                    // Default: use chat for general queries
                    targetTab = 'diagnostic-chat';
                    shouldPopulateChat = true;
                }

                // Clear search first
                globalSearch.value = '';

                // Navigate to the appropriate tab
                if (targetTab) {
                    switchTab(targetTab);

                    // Only populate chat input if it's a chat-related query or general query
                    if (targetTab === 'diagnostic-chat' && shouldPopulateChat) {
                        setTimeout(() => {
                            const chatInput = document.getElementById('chat-user-input');
                            if (chatInput) {
                                chatInput.value = query;
                                chatInput.focus();
                            }
                        }, 100);
                    }
                }
            }
        });

        // Add search icon click handler
        const searchIcon = document.querySelector('.search-icon');
        if (searchIcon) {
            searchIcon.addEventListener('click', () => {
                globalSearch.focus();
            });
        }

        // Close search results when clicking outside
        document.addEventListener('click', (e) => {
            if (!globalSearch.contains(e.target) && !searchResults.contains(e.target) && !e.target.classList.contains('search-icon')) {
                searchResults.style.display = 'none';
            }
        });
    }

    // ---------------------------------------------------------
    // 0.6. Notification Panel System
    // ---------------------------------------------------------
    const notificationBtn = document.getElementById('notification-btn');
    const notificationPanel = document.getElementById('notification-panel');
    const notificationPanelBody = document.getElementById('notification-panel-body');
    const notificationCount = document.getElementById('notification-count');
    const notificationBadge = document.getElementById('notification-badge');

    // Notifications come from real incidents (filled in by refreshIncidents)
    let notifications = [];
    const readNotificationIds = new Set(JSON.parse(localStorage.getItem('readNotifications') || '[]'));

    function setNotificationsFromIncidents(items) {
        notifications = items.slice(0, 8).map(inc => {
            const resolved = inc.status === 'resolved';
            const key = `${inc.id}:${inc.status}`;
            return {
                id: key,
                type: resolved ? 'info' : (inc.severity === 'WARNING' ? 'warning' : 'critical'),
                title: inc.title,
                message: resolved ? `Resolved. ${inc.resolution || ''}`.trim() : (inc.details || ''),
                time: timeAgo(resolved ? inc.resolved_at : inc.created_at),
                read: readNotificationIds.has(key)
            };
        });
        renderNotifications();
    }

    function renderNotifications() {
        const unreadCount = notifications.filter(n => !n.read).length;

        // Update badge visibility
        if (unreadCount > 0) {
            notificationBadge.style.display = 'block';
            notificationCount.textContent = `${unreadCount} new`;
        } else {
            notificationBadge.style.display = 'none';
            notificationCount.textContent = 'All read';
        }

        // Render notification items
        if (notifications.length === 0) {
            notificationPanelBody.innerHTML = '<div class="notification-empty">No incidents yet</div>';
        } else {
            notificationPanelBody.innerHTML = notifications.map(notif => `
                <div class="notification-item ${notif.read ? 'read' : ''}" data-id="${escapeHtml(notif.id)}">
                    <div class="notification-item-header">
                        <span class="notification-title">${escapeHtml(notif.title)}</span>
                        <span class="notification-time">${escapeHtml(notif.time)}</span>
                    </div>
                    <div class="notification-message">${escapeHtml(notif.message)}</div>
                    <span class="notification-type ${notif.type}">${notif.type}</span>
                </div>
            `).join('');

            // Add click handlers to mark as read
            document.querySelectorAll('.notification-item').forEach(item => {
                item.addEventListener('click', () => {
                    const id = item.dataset.id;
                    const notification = notifications.find(n => n.id === id);
                    if (notification) {
                        notification.read = true;
                        readNotificationIds.add(id);
                        localStorage.setItem('readNotifications', JSON.stringify([...readNotificationIds].slice(-100)));
                        renderNotifications();
                    }
                });
            });
        }
    }

    if (notificationBtn && notificationPanel) {
        // Toggle notification panel
        notificationBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = notificationPanel.style.display === 'block';
            notificationPanel.style.display = isVisible ? 'none' : 'block';

            if (!isVisible) {
                renderNotifications();
            }
        });

        // Close notification panel when clicking outside
        document.addEventListener('click', (e) => {
            if (!notificationPanel.contains(e.target) && !notificationBtn.contains(e.target)) {
                notificationPanel.style.display = 'none';
            }
        });

        // Initial render
        renderNotifications();
    }

    // ---------------------------------------------------------
    // 1. Navigation Tab Switching System
    // ---------------------------------------------------------
    const navItems = document.querySelectorAll('.nav-item');
    const tabPanes = document.querySelectorAll('.tab-pane');

    function switchTab(targetTabId) {
        navItems.forEach(item => {
            if (item.getAttribute('data-tab') === targetTabId) {
                item.classList.add('active');
            } else {
                item.classList.remove('active');
            }
        });

        tabPanes.forEach(pane => {
            if (pane.id === targetTabId) {
                pane.classList.add('active');
            } else {
                pane.classList.remove('active');
            }
        });

        // Scroll to top when switching tabs to prevent layout displacement
        window.scrollTo({ top: 0, behavior: 'smooth' });

        // Trigger dynamic data fetch when opening specific tabs
        if (targetTabId === 'memory-core') {
            fetchDatabaseCollections();
        }
    }

    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            const targetTab = item.getAttribute('data-tab');
            switchTab(targetTab);
        });
    });

    // Sub-tab Navigation (Database Collections Explorer)
    const subTabs = document.querySelectorAll('.sub-tab');
    const subtabPanes = document.querySelectorAll('.subtab-pane');

    subTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const targetSubtab = tab.getAttribute('data-subtab');

            subTabs.forEach(t => t.classList.remove('active'));
            subtabPanes.forEach(p => p.classList.remove('active'));

            tab.classList.add('active');
            document.getElementById(targetSubtab).classList.add('active');
            
            // Refresh database on sub-tab navigation
            fetchDatabaseCollections();
        });
    });

    // ---------------------------------------------------------
    // 2. Terminal Log Capture & Stream Visualizer
    // ---------------------------------------------------------
    const terminalLogs = document.getElementById('live-terminal-logs');

    function clearTerminal() {
        terminalLogs.innerHTML = '';
    }

    function logTerminalLine(message, type = 'info') {
        const time = new Date().toLocaleTimeString();
        let colorClass = '';
        
        if (type === 'success') colorClass = 'text-success';
        else if (type === 'error') colorClass = 'text-error';
        else if (type === 'tool') colorClass = 'text-warning'; // Gold color for tool trigger
        else if (type === 'sys') colorClass = 'text-muted'; // Greyscale for system
        
        const line = document.createElement('div');
        line.className = `log-line ${colorClass}`;
        
        // Highlight tool triggers and success states
        let formattedMessage = message;
        if (message.includes('Tool Triggered:')) {
            line.style.borderLeft = '2px solid var(--accent-orange)';
            line.style.paddingLeft = '6px';
            line.style.background = 'rgba(255, 122, 0, 0.05)';
        } else if (type === 'success') {
            line.style.borderLeft = '2px solid var(--accent-green)';
            line.style.paddingLeft = '6px';
            line.style.background = 'rgba(52, 168, 83, 0.05)';
        }

        line.innerHTML = `[${time}] <span class="text-muted">[${type.toUpperCase()}]</span> ${formattedMessage}`;
        terminalLogs.appendChild(line);
        terminalLogs.scrollTop = terminalLogs.scrollHeight;
    }

    function streamTraces(traces) {
        if (!traces || !Array.isArray(traces)) return;
        traces.forEach(trace => {
            let type = 'info';
            let lower = trace.toLowerCase();
            
            if (lower.includes('[error]') || lower.includes('error')) type = 'error';
            else if (lower.includes('successfully') || lower.includes('complete') || lower.includes('done')) type = 'success';
            else if (lower.includes('tool triggered')) type = 'tool';
            else if (lower.includes('[sys]')) type = 'sys';

            // Clean log prefix if present from Python formatting
            let cleanTrace = trace.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} \[[A-Z]+\] /, '');
            logTerminalLine(cleanTrace, type);
        });
    }

    // ---------------------------------------------------------
    // 3. Database Explorer Controller (Live MongoDB Fetch)
    // ---------------------------------------------------------
    const dbUserCard = document.getElementById('db-user-data');
    const sessionsList = document.getElementById('sessions-list-container');
    const vectorsList = document.getElementById('vectors-list-container');

    async function fetchDatabaseCollections() {
        try {
            const res = await apiFetch(`${API_BASE}/api/db/collections`);
            if (!res.ok) throw new Error('Database API endpoint error');
            const data = await res.json();

            // 1. Render Users Collection
            dbUserCard.innerHTML = '';
            if (data.users && data.users.length > 0) {
                data.users.forEach(user => {
                    const doc = document.createElement('div');
                    doc.className = 'db-document';
                    doc.innerHTML = `
                        <div class="doc-header">
                            <span class="doc-id">id: "${user._id}"</span>
                            <span class="doc-tag">Collection: users</span>
                        </div>
                        <pre class="doc-body">${JSON.stringify(user, null, 2)}</pre>
                    `;
                    dbUserCard.appendChild(doc);
                });
            } else {
                dbUserCard.innerHTML = '<div class="db-document"><pre class="doc-body">// No user profiles indexed in users collection.</pre></div>';
            }

            // 2. Render Incident Sessions Collection
            sessionsList.innerHTML = '';
            if (data.sessions && data.sessions.length > 0) {
                data.sessions.forEach(sess => {
                    const doc = document.createElement('div');
                    doc.className = 'db-document';
                    doc.innerHTML = `
                        <div class="doc-header">
                            <span class="doc-id">id: "${sess._id}"</span>
                            <span class="doc-tag">Collection: sessions</span>
                        </div>
                        <pre class="doc-body">${JSON.stringify(sess, null, 2)}</pre>
                    `;
                    sessionsList.appendChild(doc);
                });
            } else {
                sessionsList.innerHTML = '<div class="db-document"><pre class="doc-body">// No conversational sessions found.</pre></div>';
            }

            // 3. Render Vector Runbooks Collection
            vectorsList.innerHTML = '';
            if (data.knowledge_vectors && data.knowledge_vectors.length > 0) {
                data.knowledge_vectors.forEach(vec => {
                    const doc = document.createElement('div');
                    doc.className = 'db-document';
                    doc.innerHTML = `
                        <div class="doc-header">
                            <span class="doc-id">id: "${vec._id}"</span>
                            <span class="doc-tag">Collection: knowledge_vectors</span>
                        </div>
                        <pre class="doc-body">${JSON.stringify(vec, null, 2)}</pre>
                    `;
                    vectorsList.appendChild(doc);
                });
            } else {
                vectorsList.innerHTML = '<div class="db-document"><pre class="doc-body">// No vector-embedded runbooks found in grounding collection.</pre></div>';
            }
        } catch (err) {
            console.error('Error fetching database collections:', err);
            dbUserCard.textContent = `// Failed to load live MongoDB data: ${err.message}\n// Ensure Flask API is running on ${API_BASE}`;
        }
    }

    // ---------------------------------------------------------
    // 4. Live Chat Client (Vertex AI Gemini chat endpoint)
    // ---------------------------------------------------------
    const chatInput = document.getElementById('chat-user-input');
    const sendBtn = document.getElementById('send-chat-btn');
    const chatMessages = document.getElementById('chat-messages-container');
    const modelSelector = document.getElementById('model-selector');
    const userIdInput = document.getElementById('user-id-input');

    // ------------------------------------------------------------------
    // Models: the free demo models, plus any model the visitor's own key can use.
    // Option values are "provider:model", e.g. "anthropic:claude-opus-5-6".
    // ------------------------------------------------------------------
    const DEFAULT_MODEL = 'server:gemini-4-hydrogen';
    const PROVIDER_NAMES = { server: 'Demo', anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };
    const KEY_HINTS = {
        anthropic: 'Create a key at console.anthropic.com under API keys.',
        openai: 'Create a key at platform.openai.com under API keys.',
        gemini: 'Create a key at aistudio.google.com under Get API key.'
    };
    const readJson = (name, fallback) => { try { return JSON.parse(localStorage.getItem(name)) || fallback; } catch (e) { return fallback; } };
    let providerKeys = readJson('providerKeys', {});      // provider -> key (this browser only)
    let providerModels = readJson('providerModels', {});  // provider -> [{id, name}]
    const modelNames = {};                                // model id -> display name
    // Picked first when a key is added, if the key has them: fast, capable chat models
    const PREFERRED_MODELS = {
        gemini: ['gemini-4-hydrogen', 'gemini-3.5-flash'],
        anthropic: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5'],
        openai: []
    };

    function splitModel(value) {
        const v = value || DEFAULT_MODEL;
        const i = v.indexOf(':');
        // Older visits saved plain names such as gemini-4-hydrogen
        return i === -1 ? { provider: 'server', model: v } : { provider: v.slice(0, i), model: v.slice(i + 1) };
    }

    // Turns an API model id such as gemini-4-hydrogen into "Gemini 4 Hydrogen"
    function prettyModelName(id) {
        if (modelNames[id]) return modelNames[id];
        return (id || '').split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }

    function buildModelOptions(selected) {
        if (!modelSelector) return;
        modelSelector.querySelectorAll('optgroup[data-provider]').forEach(g => g.remove());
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
            modelSelector.appendChild(group);
        });
        let want = selected || localStorage.getItem('selectedModel') || DEFAULT_MODEL;
        if (want.indexOf(':') === -1) want = `server:${want}`;
        const known = Array.from(modelSelector.options).some(o => o.value === want);
        modelSelector.value = known ? want : DEFAULT_MODEL;
        updateModelDescription(modelSelector.value);
    }

    const modelDescription = document.getElementById('model-description');

    function updateModelDescription(value) {
        if (!modelDescription) return;
        const { provider, model } = splitModel(value);
        if (provider === 'server') {
            modelDescription.textContent = model === 'gemini-3.5-flash' ? 'Free demo model (alternative)' : 'Free demo model (fast)';
        } else {
            modelDescription.textContent = `Uses your ${PROVIDER_NAMES[provider]} key`;
        }
    }

    if (modelSelector) {
        buildModelOptions();
        modelSelector.addEventListener('change', () => {
            localStorage.setItem('selectedModel', modelSelector.value);
            updateModelDescription(modelSelector.value);
            logTerminalLine(`Switched to ${prettyModelName(splitModel(modelSelector.value).model)}`, 'sys');
        });
    }

    // Own-key window
    const keysModal = document.getElementById('keys-modal');
    const keysForm = document.getElementById('keys-form');
    const keysProvider = document.getElementById('keys-provider');
    const keysInput = document.getElementById('keys-input');
    const keysStatus = document.getElementById('keys-status');
    const keysHint = document.getElementById('keys-hint');
    const keysSaved = document.getElementById('keys-saved');

    function setKeysStatus(message, ok) {
        keysStatus.textContent = message;
        keysStatus.style.color = ok ? '#4ade80' : '#f87171';
    }

    function refreshKeysWindow() {
        const provider = keysProvider.value;
        keysHint.textContent = KEY_HINTS[provider];
        const key = providerKeys[provider];
        keysInput.value = '';
        keysInput.placeholder = key ? `Saved key ending in ${key.slice(-4)} (paste a new one to replace it)` : 'Paste your API key';
        const saved = Object.keys(providerKeys).filter(p => providerKeys[p]);
        keysSaved.textContent = saved.length
            ? 'Saved in this browser: ' + saved.map(p => `${PROVIDER_NAMES[p]} (${(providerModels[p] || []).length} models)`).join(', ')
            : 'No keys saved in this browser.';
    }

    function openKeysWindow() {
        setKeysStatus('', true);
        const current = splitModel(modelSelector ? modelSelector.value : '').provider;
        if (PROVIDER_NAMES[current] && current !== 'server') keysProvider.value = current;
        refreshKeysWindow();
        keysModal.style.display = 'flex';
        keysInput.focus();
    }

    const openKeysBtn = document.getElementById('open-keys-btn');
    if (openKeysBtn && keysModal) {
        openKeysBtn.addEventListener('click', openKeysWindow);
        document.getElementById('keys-close').addEventListener('click', () => { keysModal.style.display = 'none'; });
        keysProvider.addEventListener('change', () => { setKeysStatus('', true); refreshKeysWindow(); });

        document.getElementById('keys-remove').addEventListener('click', () => {
            const provider = keysProvider.value;
            delete providerKeys[provider];
            delete providerModels[provider];
            localStorage.setItem('providerKeys', JSON.stringify(providerKeys));
            localStorage.setItem('providerModels', JSON.stringify(providerModels));
            buildModelOptions();
            refreshKeysWindow();
            setKeysStatus(`${PROVIDER_NAMES[provider]} key removed from this browser.`, true);
        });

        keysForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const provider = keysProvider.value;
            const key = keysInput.value.trim() || providerKeys[provider];
            if (!key) { setKeysStatus('Paste a key first.', false); return; }
            setKeysStatus('Checking the key and loading its models...', true);
            try {
                const res = await apiFetch(`${API_BASE}/api/models`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Provider-Key': key },
                    body: JSON.stringify({ provider })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) { setKeysStatus(data.error || `Server returned HTTP ${res.status}`, false); return; }
                if (!data.models.length) { setKeysStatus('The key works, but it has no chat models.', false); return; }
                providerKeys[provider] = key;
                providerModels[provider] = data.models;
                localStorage.setItem('providerKeys', JSON.stringify(providerKeys));
                localStorage.setItem('providerModels', JSON.stringify(providerModels));
                const ids = data.models.map(m => m.id);
                const pick = data.models.find(m => m.id === (PREFERRED_MODELS[provider] || []).find(id => ids.includes(id))) || data.models[0];
                buildModelOptions(`${provider}:${pick.id}`);
                localStorage.setItem('selectedModel', modelSelector.value);
                refreshKeysWindow();
                setKeysStatus(`Key works: ${data.models.length} models added. ${pick.name} is selected.`, true);
                logTerminalLine(`Loaded ${data.models.length} ${PROVIDER_NAMES[provider]} models from your key`, 'sys');
            } catch (err) {
                setKeysStatus('Could not reach the SentinelOps server. It may be waking up; try again in a minute.', false);
            }
        });
    }

    // Load saved user ID preference
    const savedUserId = localStorage.getItem('userId') || 'AvishManiar21';
    if (userIdInput) {
        userIdInput.value = savedUserId;
    }

    // Update sidebar username display
    function updateSidebarUsername(userId) {
        const sidebarUsername = document.getElementById('sidebar-username');
        const sidebarAvatar = document.getElementById('sidebar-avatar');
        if (sidebarUsername) {
            sidebarUsername.textContent = userId;
        }
        if (sidebarAvatar && userId) {
            // Create initials from user ID
            const initials = userId
                .split(/[_\-\.]/)
                .map(part => part[0])
                .join('')
                .toUpperCase()
                .substring(0, 2);
            sidebarAvatar.textContent = initials || 'AM';
        }
    }

    // Initial sidebar update
    updateSidebarUsername(savedUserId);

    // Save user ID when changed
    if (userIdInput) {
        userIdInput.addEventListener('change', () => {
            const newUserId = userIdInput.value.trim() || 'AvishManiar21';
            localStorage.setItem('userId', newUserId);
            updateSidebarUsername(newUserId);
            logTerminalLine(`User ID changed to: ${newUserId}`, 'sys');
        });

        userIdInput.addEventListener('input', () => {
            const newUserId = userIdInput.value.trim() || 'AvishManiar21';
            updateSidebarUsername(newUserId);
        });
    }

    function appendChatMessage(sender, text, modelUsed, groundingSources) {
        const msg = document.createElement('div');
        msg.className = `message ${sender}`;
        let bubble = `<div class="message-bubble">${text}</div>`;
        if (sender === 'agent' && modelUsed) {
            bubble += `<div class="model-badge">${prettyModelName(modelUsed)}</div>`;
        }
        // Add grounding sources if available
        if (sender === 'agent' && groundingSources && groundingSources.length > 0) {
            bubble += '<div class="grounding-sources">';
            bubble += '<div class="grounding-header">📚 MongoDB Atlas Vector Search Results</div>';
            groundingSources.forEach((source, idx) => {
                const scorePercent = Math.round(source.score * 100);
                bubble += `
                    <div class="grounding-item">
                        <span class="grounding-rank">#${idx + 1}</span>
                        <span class="grounding-title">${source.title}</span>
                        <span class="grounding-score">${scorePercent}% match</span>
                    </div>
                `;
            });
            bubble += '</div>';
        }
        msg.innerHTML = bubble;
        chatMessages.appendChild(msg);
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    async function handleChat() {
        const query = chatInput.value.trim();
        if (!query) return;

        const selected = splitModel(modelSelector ? modelSelector.value : DEFAULT_MODEL);
        const selectedModel = selected.model;
        if (selected.provider !== 'server' && !providerKeys[selected.provider]) {
            appendChatMessage('agent', `⚠️ <strong>No ${PROVIDER_NAMES[selected.provider]} key saved.</strong> Add it with "Use your own API key".`);
            return;
        }
        const currentUserId = userIdInput ? userIdInput.value.trim() || 'AvishManiar21' : 'AvishManiar21';

        // Append user prompt
        appendChatMessage('user', query);
        chatInput.value = '';

        // Add mock thinking indicator
        const thinkingBubble = document.createElement('div');
        thinkingBubble.className = 'message agent thinking';
        const modelName = prettyModelName(selectedModel);
        thinkingBubble.innerHTML = `<div class="message-bubble"><span class="loading-dots">${modelName} is searching runbooks and reasoning...</span></div>`;
        chatMessages.appendChild(thinkingBubble);
        chatMessages.scrollTop = chatMessages.scrollHeight;

        logTerminalLine(`Received SRE request: "${query}" [User: ${currentUserId}, Model: ${selectedModel}]`, 'sys');

        try {
            const chatHeaders = { 'Content-Type': 'application/json' };
            if (selected.provider !== 'server') chatHeaders['X-Provider-Key'] = providerKeys[selected.provider];
            const res = await apiFetch(`${API_BASE}/api/chat`, {
                method: 'POST',
                headers: chatHeaders,
                body: JSON.stringify({
                    message: query,
                    user_id: currentUserId,
                    model: selectedModel,
                    provider: selected.provider
                })
            });

            // Remove thinking bubble
            chatMessages.removeChild(thinkingBubble);

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const reason = data.error || `Server returned HTTP ${res.status}`;
                appendChatMessage('agent', `⚠️ <strong>Could not answer</strong>: ${escapeHtml(reason)}`);
                logTerminalLine(`Chat request failed: ${reason}`, 'error');
                return;
            }

            // Render agent completion with model badge and grounding sources
            appendChatMessage('agent', data.response, data.model_used || selectedModel, data.grounding_sources);

            // Stream captured operational traces
            streamTraces(data.traces);
            
            // Auto refresh database explorer collections
            fetchDatabaseCollections();

        } catch (err) {
            chatMessages.removeChild(thinkingBubble);
            appendChatMessage('agent', `❌ <strong>Could not reach the SentinelOps server.</strong> It may be waking up (free hosting sleeps when idle); try again in a minute.`);
            logTerminalLine(`Failed to query SRE API: ${err.message}`, 'error');
        }
    }

    sendBtn.addEventListener('click', handleChat);
    chatInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') handleChat();
    });

    // ---------------------------------------------------------
    // 5. Live incidents (UptimeRobot -> diagnosis -> GitHub issue)
    // ---------------------------------------------------------
    const incidentsList = document.getElementById('incidents-list');
    const issuesList = document.getElementById('issues-list');

    function timeAgo(iso) {
        if (!iso) return '';
        const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return `${Math.floor(s / 60)} min ago`;
        if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
        return `${Math.floor(s / 86400)} days ago`;
    }

    function renderIncidents(items, githubEnabled) {
        setNotificationsFromIncidents(items);
        if (!incidentsList) return;
        if (!items.length) {
            incidentsList.innerHTML = '<p class="section-desc">No incidents yet. When a monitored app goes down, it shows up here.</p>';
        } else {
            incidentsList.innerHTML = items.map(inc => {
                const resolved = inc.status === 'resolved';
                const badge = resolved ? 'RESOLVED' : (inc.status === 'diagnosing' ? 'DIAGNOSING' : inc.severity);
                const when = resolved ? `Resolved ${timeAgo(inc.resolved_at)}` : `Opened ${timeAgo(inc.created_at)}`;
                const sources = (inc.grounding_sources || []).map(s => `${escapeHtml(s.title)} (${Math.round(s.score * 100)}%)`).join(' · ');
                const issue = inc.issue_url ? ` · <a href="${escapeHtml(inc.issue_url)}" target="_blank" rel="noopener">Issue #${inc.issue_number}</a>` : '';
                const diagnosis = inc.diagnosis
                    ? `<details><summary>Diagnosis</summary><div style="white-space:pre-wrap;margin-top:6px;">${escapeHtml(inc.diagnosis)}</div></details>`
                    : (inc.status === 'diagnosing' ? '<p>Agent is diagnosing...</p>' : '');
                return `<div class="incident-item ${resolved ? 'resolved' : 'high-alert'}">
                    <div class="incident-badge">${escapeHtml(badge)}</div>
                    <div class="incident-info">
                        <h3>${escapeHtml(inc.title)}</h3>
                        <p>${escapeHtml(inc.details)}</p>
                        ${sources ? `<p><strong>Runbooks:</strong> ${sources}</p>` : ''}
                        ${diagnosis}
                        <span class="timestamp-label">${when} · ${escapeHtml(inc.source)}${issue}</span>
                    </div>
                    ${resolved ? '<span class="check-mark">✓</span>' : ''}
                </div>`;
            }).join('');
        }
        if (issuesList) {
            const withIssues = items.filter(i => i.issue_url);
            if (!githubEnabled) {
                issuesList.innerHTML = '<p class="section-desc">GitHub issue creation is not configured on the server.</p>';
            } else if (!withIssues.length) {
                issuesList.innerHTML = '<p class="section-desc">No issues opened yet.</p>';
            } else {
                issuesList.innerHTML = withIssues.slice(0, 8).map(i => `<div class="incident-item ${i.status === 'resolved' ? 'resolved' : 'high-alert'}">
                    <div class="incident-badge">${i.status === 'resolved' ? 'CLOSED' : 'OPEN'}</div>
                    <div class="incident-info"><h3><a href="${escapeHtml(i.issue_url)}" target="_blank" rel="noopener">#${i.issue_number} ${escapeHtml(i.title)}</a></h3>
                    <span class="timestamp-label">${timeAgo(i.created_at)}</span></div></div>`).join('');
            }
        }
    }

    let incidentPoll = null;
    async function refreshIncidents() {
        if (!incidentsList || !accessCode) return;
        try {
            const res = await apiFetch(`${API_BASE}/api/incidents`);
            if (!res.ok) return;
            const data = await res.json();
            renderIncidents(data.incidents || [], data.github_issues);
            // Poll faster while an incident is being diagnosed
            clearTimeout(incidentPoll);
            const busy = (data.incidents || []).some(i => i.status === 'diagnosing');
            incidentPoll = setTimeout(refreshIncidents, busy ? 4000 : 30000);
        } catch (err) {
            incidentsList.innerHTML = '<p class="section-desc">Could not load incidents. The server may be waking up.</p>';
            clearTimeout(incidentPoll);
            incidentPoll = setTimeout(refreshIncidents, 15000);
        }
    }
    refreshIncidents();

    // ---------------------------------------------------------
    // 6. SRE Manuals / Wikis Vector Grounding Ingester
    // ---------------------------------------------------------
    const manualTitle = document.getElementById('manual-title');
    const manualContent = document.getElementById('manual-content');
    const chunkSlider = document.getElementById('chunk-slider');
    const sliderOut = document.getElementById('slider-out');
    const embedSubmitBtn = document.getElementById('embed-submit-btn');
    const indexerTerminal = document.getElementById('indexer-terminal-screen');

    chunkSlider.addEventListener('input', () => {
        sliderOut.textContent = chunkSlider.value;
    });

    function logIndexerLine(msg, status = 'info') {
        const time = new Date().toLocaleTimeString();
        const line = document.createElement('div');
        let col = status === 'sys' ? 'text-muted' : status === 'success' ? 'text-success' : '';
        line.innerHTML = `[${time}] [<span class="${col}">${status.toUpperCase()}</span>] ${msg}`;
        indexerTerminal.appendChild(line);
        indexerTerminal.scrollTop = indexerTerminal.scrollHeight;
    }

    embedSubmitBtn.addEventListener('click', async () => {
        const title = manualTitle.value.trim();
        const content = manualContent.value.trim();

        if (!title || !content) {
            alert('Please fill out both the runbook Title and Content.');
            return;
        }

        indexerTerminal.innerHTML = '';
        logIndexerLine('Initializing text grounding ingestion workflow...', 'sys');
        logIndexerLine(`Chunk limits computed at max ${chunkSlider.value} characters.`, 'info');

        try {
            embedSubmitBtn.setAttribute('disabled', 'true');
            embedSubmitBtn.textContent = 'Vectorizing & Uploading...';

            const res = await apiFetch(`${API_BASE}/api/runbook/ingest`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title, content })
            });

            embedSubmitBtn.removeAttribute('disabled');
            embedSubmitBtn.textContent = 'Embed & Upload to MongoDB Atlas';

            if (!res.ok) throw new Error('Ingestion API returned error');
            const data = await res.json();

            // Render log traces inside ingester terminal
            if (data.traces) {
                data.traces.forEach(t => {
                    let clean = t.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} \[[A-Z]+\] /, '');
                    if (clean.includes('Document indexed successfully') || clean.includes('indexed successfully')) {
                        logIndexerLine(clean, 'success');
                    } else if (clean.includes('Generating 768-dimension')) {
                        logIndexerLine(clean, 'info');
                    } else if (clean.includes('GCS') || clean.includes('Cloud Storage')) {
                        logIndexerLine(clean, 'success');
                    } else {
                        logIndexerLine(clean, 'sys');
                    }
                });
            }

            // Show GCS backup URL if available
            if (data.gcs_url && data.gcs_url.startsWith('gs://')) {
                logIndexerLine(`✓ Backup saved to Google Cloud Storage: ${data.gcs_url}`, 'success');
            }

            logIndexerLine(`Pipeline compilation successful. Grounding database synchronized!`, 'success');

            // Reset inputs
            manualTitle.value = '';
            manualContent.value = '';

            // Update database tabs
            fetchDatabaseCollections();

        } catch (err) {
            embedSubmitBtn.removeAttribute('disabled');
            embedSubmitBtn.textContent = 'Embed & Upload to MongoDB Atlas';
            logIndexerLine(`Ingestion pipeline collapsed: ${err.message}`, 'sys');
            logIndexerLine('Error contacting Python grounding service. Check API logs.', 'sys');
        }
    });

    // ---------------------------------------------------------
    // 7. Webhook Alert Tester
    // ---------------------------------------------------------
    const webhookUrlDisplay = document.getElementById('webhook-url');
    const testWebhookBtn = document.getElementById('test-webhook-btn');
    const webhookResponse = document.getElementById('webhook-response');
    const webhookResponseText = document.getElementById('webhook-response-text');

    // Display webhook URL
    if (webhookUrlDisplay) {
        webhookUrlDisplay.textContent = `${API_BASE}/api/webhook/alert`;
    }

    const testWebhookUpBtn = document.getElementById('test-webhook-up-btn');

    async function sendTestAlert(button, status) {
        const label = button.textContent;
        try {
            button.setAttribute('disabled', 'true');
            button.textContent = 'Sending...';
            const res = await apiFetch(`${API_BASE}/api/incidents/test`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status })
            });
            const data = await res.json();
            webhookResponse.style.display = 'block';
            webhookResponseText.textContent = JSON.stringify(data, null, 2);
            refreshIncidents();
        } catch (err) {
            webhookResponse.style.display = 'block';
            webhookResponseText.textContent = `Error: ${err.message}`;
        } finally {
            button.removeAttribute('disabled');
            button.textContent = label;
        }
    }

    if (testWebhookBtn) testWebhookBtn.addEventListener('click', () => sendTestAlert(testWebhookBtn, 'down'));
    if (testWebhookUpBtn) testWebhookUpBtn.addEventListener('click', () => sendTestAlert(testWebhookUpBtn, 'up'));

    // Auto-fetch data on startup
    fetchDatabaseCollections();

    // ---------------------------------------------------------
    // 12. System Status Monitoring
    // ---------------------------------------------------------
    const statusBadge = document.querySelector('.credit-status-badge');
    const statusDot = document.querySelector('.credit-dot');
    const statusText = document.querySelector('.status-text');
    let statusDetailsPanel = null;

    // Create status details panel
    function createStatusDetailsPanel() {
        const panel = document.createElement('div');
        panel.className = 'status-details-panel';
        panel.style.display = 'none';
        panel.innerHTML = `
            <div class="status-details-header">
                <h3>System Health</h3>
                <button class="close-status-panel">×</button>
            </div>
            <div class="status-details-body">
                <div class="status-service">
                    <div class="status-service-header">
                        <span class="status-service-icon" data-service="backend">●</span>
                        <span class="status-service-name">Backend API</span>
                    </div>
                    <span class="status-service-message" data-service="backend">Checking...</span>
                </div>
                <div class="status-service">
                    <div class="status-service-header">
                        <span class="status-service-icon" data-service="vertex_ai">●</span>
                        <span class="status-service-name">Vertex AI / Gemini</span>
                    </div>
                    <span class="status-service-message" data-service="vertex_ai">Checking...</span>
                </div>
                <div class="status-service">
                    <div class="status-service-header">
                        <span class="status-service-icon" data-service="mongodb">●</span>
                        <span class="status-service-name">MongoDB Atlas</span>
                    </div>
                    <span class="status-service-message" data-service="mongodb">Checking...</span>
                </div>
                <div class="status-service">
                    <div class="status-service-header">
                        <span class="status-service-icon" data-service="mcp_server">●</span>
                        <span class="status-service-name">MongoDB MCP Server</span>
                    </div>
                    <span class="status-service-message" data-service="mcp_server">Checking...</span>
                </div>
            </div>
            <div class="status-details-footer">
                <span class="status-timestamp">Last checked: Never</span>
            </div>
        `;
        document.body.appendChild(panel);
        return panel;
    }

    statusDetailsPanel = createStatusDetailsPanel();

    // Update status badge based on health data
    function updateSystemStatus(healthData) {
        const overallStatus = healthData.overall_status || 'unknown';

        // Update badge appearance
        statusBadge.setAttribute('data-status', overallStatus);

        // Update status text
        const statusMessages = {
            'online': 'All Systems Operational',
            'degraded': 'Partial Service Available',
            'offline': 'Service Unavailable',
            'unknown': 'Status Unknown'
        };
        statusText.textContent = `System Status: ${statusMessages[overallStatus] || 'Unknown'}`;

        // Update details panel if exists
        if (healthData.services) {
            Object.keys(healthData.services).forEach(serviceName => {
                const service = healthData.services[serviceName];
                const icon = statusDetailsPanel.querySelector(`[data-service="${serviceName}"].status-service-icon`);
                const message = statusDetailsPanel.querySelector(`[data-service="${serviceName}"].status-service-message`);

                if (icon && message) {
                    icon.setAttribute('data-status', service.status);
                    message.textContent = service.message || 'Unknown';
                }
            });
        }

        // Update timestamp
        const timestamp = statusDetailsPanel.querySelector('.status-timestamp');
        if (timestamp && healthData.timestamp) {
            const date = new Date(healthData.timestamp);
            timestamp.textContent = `Last checked: ${date.toLocaleTimeString()}`;
        }
    }

    // Fetch health status
    async function fetchHealthStatus() {
        try {
            const res = await apiFetch(`${API_BASE}/api/health`);
            const data = await res.json();
            updateSystemStatus(data);
        } catch (err) {
            console.error('Health check failed:', err);
            updateSystemStatus({
                overall_status: 'offline',
                services: {
                    backend: { status: 'offline', message: 'Cannot reach backend' },
                    vertex_ai: { status: 'unknown', message: 'Not checked' },
                    mongodb: { status: 'unknown', message: 'Not checked' },
                    mcp_server: { status: 'unknown', message: 'Not checked' }
                }
            });
        }
    }

    // Toggle status details panel
    statusBadge.addEventListener('click', () => {
        if (statusDetailsPanel.style.display === 'none') {
            statusDetailsPanel.style.display = 'block';
            fetchHealthStatus(); // Refresh on open
        } else {
            statusDetailsPanel.style.display = 'none';
        }
    });

    // Close panel
    statusDetailsPanel.querySelector('.close-status-panel').addEventListener('click', () => {
        statusDetailsPanel.style.display = 'none';
    });

    // Close panel when clicking outside
    document.addEventListener('click', (e) => {
        if (!statusBadge.contains(e.target) && !statusDetailsPanel.contains(e.target)) {
            statusDetailsPanel.style.display = 'none';
        }
    });

    // Initial health check
    fetchHealthStatus();

    // Auto-refresh every 30 seconds
    setInterval(fetchHealthStatus, 30000);
});
