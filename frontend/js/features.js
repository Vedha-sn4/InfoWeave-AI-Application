// Modular UI controllers for InfoWeave AI upgraded features:
// - Multi-document AI Assistant conversations & document scoping
// - Smart Task & Deadline Manager (list + timeline view + local reminders)
// - Interactive Knowledge Graph
// - Document Summary viewer / regeneration / copy
// - Extended Overview analytics dashboard & activity feed
// - Backend / Ollama / Remote Access connection settings

(function () {
    const REMINDER_SENT_KEY = "infoweave.reminded-tasks.v1";

    const state = {
        activeConversationId: null,
        conversations: [],
        selectedDocumentIds: [],
        tasks: [],
        taskView: "list",
        editingTaskId: null,
        graphViewer: null,
        selectedEntityId: null,
        reminderTimer: null,
        dashboardDays: 0,
    };

    function el(tag, className = "", text = "") {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function escapeDateLabel(value) {
        if (!value) return "No due date";
        const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
        if (Number.isNaN(d.getTime())) return String(value);
        return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    }

    function statusLabel(status) {
        return (
            {
                pending: "Pending",
                in_progress: "In Progress",
                completed: "Completed",
                overdue: "Overdue",
            }[status] || status || "Pending"
        );
    }

    function priorityLabel(priority) {
        return (
            {
                critical: "Critical",
                high: "High",
                medium: "Medium",
                low: "Low",
            }[priority] || priority || "Medium"
        );
    }

    function summaryStatusLabel(status) {
        return (
            {
                completed: "Summary ready",
                processing: "Summarizing…",
                pending: "Summary pending",
                unavailable: "Ollama offline",
                failed: "Summary failed",
            }[status] || status || "Pending"
        );
    }

    function setInlineFeedback(id, message, tone = "") {
        const node = document.getElementById(id);
        if (!node) return;
        node.textContent = message;
        node.className = `feedback ${tone ? `feedback-${tone}` : ""}`.trim();
    }

    // =========================================================================
    // 1. OVERVIEW ANALYTICS & ACTIVITY FEED
    // =========================================================================

    async function loadDashboardAnalytics() {
        const daysSelect = document.getElementById("dashboard-range");
        const days = daysSelect ? Number(daysSelect.value) || 0 : state.dashboardDays;
        state.dashboardDays = days;

        try {
            const stats = await getDashboardStats(days);
            renderDashboardStats(stats);
        } catch (error) {
            const activity = document.getElementById("overview-activity");
            if (activity) {
                activity.replaceChildren(
                    el("p", "empty-state", `Analytics unavailable: ${error.message}`)
                );
            }
            console.error("Dashboard stats error:", error);
        }
    }

    function renderDashboardStats(stats) {
        const docs = stats.documents || {};
        const tasks = stats.tasks || {};
        const entities = stats.entities || {};
        const financial = stats.financial || {};

        const setText = (id, val) => {
            const node = document.getElementById(id);
            if (node) node.textContent = String(val);
        };

        setText("stat-entities-count", entities.total ?? 0);
        setText("stat-entities-foot", `${entities.relationships ?? 0} relationships`);
        setText("stat-tasks-total", tasks.total ?? 0);
        setText("stat-tasks-foot", `${tasks.pending ?? 0} pending · ${tasks.in_progress ?? 0} active`);
        setText("stat-overdue-count", tasks.overdue ?? 0);
        setText("stat-overdue-foot", `${tasks.completed ?? 0} completed`);
        setText("stat-financial-count", financial.count ?? 0);
        setText("stat-financial-foot", docs.failed ? `${docs.failed} doc failure(s)` : `${(stats.summaries || {}).completed ?? 0} summarized`);

        const charts = window.InfoWeaveCharts;
        if (charts) {
            charts.renderDonut(
                document.getElementById("chart-doc-status"),
                [
                    { label: "Processed", value: docs.indexed || 0, color: charts.COLORS.green },
                    { label: "Processing", value: docs.processing || 0, color: charts.COLORS.amber },
                    { label: "Failed", value: docs.failed || 0, color: charts.COLORS.red },
                ],
                "Docs",
                "Upload documents to see processing metrics."
            );

            charts.renderDonut(
                document.getElementById("chart-task-status"),
                [
                    { label: "Pending", value: tasks.pending || 0, color: charts.COLORS.violet },
                    { label: "In Progress", value: tasks.in_progress || 0, color: charts.COLORS.indigo },
                    { label: "Completed", value: tasks.completed || 0, color: charts.COLORS.green },
                    { label: "Overdue", value: tasks.overdue || 0, color: charts.COLORS.red },
                ],
                "Tasks",
                "No tasks yet. Extract from documents or create one."
            );

            const pCounts = tasks.priority_counts || {};
            charts.renderHorizontalBars(
                document.getElementById("chart-task-priority"),
                [
                    { label: "Critical", value: pCounts.critical || 0, color: charts.COLORS.red },
                    { label: "High", value: pCounts.high || 0, color: charts.COLORS.amber },
                    { label: "Medium", value: pCounts.medium || 0, color: charts.COLORS.violet },
                    { label: "Low", value: pCounts.low || 0, color: charts.COLORS.teal },
                ],
                "No task priority data yet."
            );

            const eDist = entities.distribution || {};
            charts.renderHorizontalBars(
                document.getElementById("chart-entity-dist"),
                Object.entries(eDist)
                    .sort((a, b) => b[1] - a[1])
                    .map(([type, count]) => ({
                        label: type.charAt(0).toUpperCase() + type.slice(1),
                        value: count,
                        color:
                            (window.InfoWeaveGraph?.TYPE_COLORS[type] || {}).stroke ||
                            charts.COLORS.violet,
                    })),
                "No entities indexed yet. Open Knowledge Graph to build it."
            );

            charts.renderActivityBars(
                document.getElementById("chart-upload-activity"),
                stats.upload_activity || [],
                "No document uploads recorded in this timeframe."
            );
        }

        // Upcoming deadlines list
        const upcomingEl = document.getElementById("overview-deadlines");
        if (upcomingEl) {
            upcomingEl.replaceChildren();
            const upcoming = tasks.upcoming_deadlines || [];
            if (!upcoming.length) {
                upcomingEl.appendChild(el("p", "empty-state", "No upcoming deadlines in the next 30 days."));
            } else {
                upcoming.slice(0, 5).forEach((task) => {
                    const row = el("div", "overview-insight");
                    const badge = el("span", `task-dot-badge status-${task.status}`, task.status === "overdue" ? "!" : "◷");
                    const body = el("div");
                    body.append(
                        el("strong", "", task.title),
                        el("small", "", `${escapeDateLabel(task.due_date)}${task.document_filename ? ` · ${task.document_filename}` : ""}`)
                    );
                    row.append(badge, body);
                    row.addEventListener("click", () => navigateTo("tasks"));
                    upcomingEl.appendChild(row);
                });
            }
        }

        // Financial highlights
        const finEl = document.getElementById("overview-financial");
        if (finEl) {
            finEl.replaceChildren();
            const values = financial.values || [];
            if (!values.length) {
                finEl.appendChild(el("p", "empty-state", "No monetary values extracted yet."));
            } else {
                values.slice(0, 5).forEach((item) => {
                    const row = el("div", "overview-insight");
                    const icon = el("span", "", "₹");
                    const body = el("div");
                    body.append(
                        el("strong", "", item.text),
                        el("small", "", `${item.filename || "Document"}${item.context ? ` · ${item.context.slice(0, 70)}` : ""}`)
                    );
                    row.append(icon, body);
                    finEl.appendChild(row);
                });
            }
        }

        // Recent activity feed
        const activityEl = document.getElementById("overview-activity");
        if (activityEl) {
            activityEl.replaceChildren();
            const items = stats.recent_activity || [];
            if (!items.length) {
                activityEl.appendChild(el("p", "empty-state", "Activity will appear as you upload, summarize, ask questions, and manage tasks."));
            } else {
                items.slice(0, 8).forEach((item) => {
                    const row = el("div", "activity-row");
                    const info = el("div", "activity-info");
                    info.append(el("strong", "", item.title));
                    if (item.detail) info.append(el("small", "", item.detail));
                    const time = el("span", "activity-time", item.created_at ? formatDate(item.created_at) : "");
                    row.append(info, time);
                    activityEl.appendChild(row);
                });
            }
        }
    }

    // =========================================================================
    // 2. MULTI-DOCUMENT AI ASSISTANT & CONVERSATIONS
    // =========================================================================

    function updateAssistantOllamaBadge(health) {
        const tag = document.getElementById("assistant-ollama-tag");
        if (!tag) return;
        const dot = tag.querySelector("span");
        if (!health) {
            tag.lastChild.textContent = " BACKEND OFFLINE";
            if (dot) dot.style.background = "#c75362";
            return;
        }
        const ollama = health.ollama || {};
        if (ollama.available && ollama.model_available !== false) {
            tag.lastChild.textContent = ` ${String(ollama.model || "OLLAMA").toUpperCase()} READY`;
            if (dot) dot.style.background = "#2e9b71";
        } else if (ollama.available) {
            tag.lastChild.textContent = ` MODEL MISSING`;
            if (dot) dot.style.background = "#bf8128";
        } else {
            tag.lastChild.textContent = " OLLAMA OFFLINE";
            if (dot) dot.style.background = "#c75362";
        }
    }

    function renderAssistantDocSelector() {
        const container = document.getElementById("assistant-doc-selector");
        if (!container) return;
        container.replaceChildren();
        const docs = (window.documentsCache || []).filter((d) => d.processing_status === "indexed");

        const allChip = el("button", `doc-scope-chip${state.selectedDocumentIds.length === 0 ? " active" : ""}`, "All documents");
        allChip.type = "button";
        allChip.addEventListener("click", () => {
            state.selectedDocumentIds = [];
            renderAssistantDocSelector();
        });
        container.appendChild(allChip);

        docs.forEach((doc) => {
            const active = state.selectedDocumentIds.includes(doc.id);
            const label = doc.filename.length > 26 ? `${doc.filename.slice(0, 25)}…` : doc.filename;
            const chip = el("button", `doc-scope-chip${active ? " active" : ""}`, label);
            chip.type = "button";
            chip.title = doc.filename;
            chip.addEventListener("click", () => {
                if (active) {
                    state.selectedDocumentIds = state.selectedDocumentIds.filter((id) => id !== doc.id);
                } else {
                    state.selectedDocumentIds = [...state.selectedDocumentIds, doc.id];
                }
                renderAssistantDocSelector();
            });
            container.appendChild(chip);
        });
    }

    async function loadConversations(selectFirst = false) {
        const listEl = document.getElementById("conversation-list");
        if (!listEl) return;
        try {
            const result = await listConversations();
            state.conversations = result.conversations || [];
            renderConversationList();
            if (selectFirst && !state.activeConversationId && state.conversations.length) {
                await openConversation(state.conversations[0].id);
            }
        } catch (error) {
            listEl.replaceChildren(el("p", "empty-state", "Conversations unavailable."));
            console.error("Could not load conversations:", error);
        }
    }

    function renderConversationList() {
        const listEl = document.getElementById("conversation-list");
        if (!listEl) return;
        listEl.replaceChildren();
        if (!state.conversations.length) {
            listEl.appendChild(el("p", "empty-state", "No saved conversations yet."));
            return;
        }
        state.conversations.forEach((conv) => {
            const row = el("div", `conversation-item${conv.id === state.activeConversationId ? " active" : ""}`);
            const openBtn = el("button", "conversation-open", "");
            openBtn.type = "button";
            openBtn.append(
                el("strong", "", conv.title || "New conversation"),
                el("small", "", `${conv.message_count || 0} message${conv.message_count === 1 ? "" : "s"}`)
            );
            openBtn.addEventListener("click", () => openConversation(conv.id));

            const delBtn = el("button", "conversation-delete", "×");
            delBtn.type = "button";
            delBtn.title = "Delete conversation";
            delBtn.setAttribute("aria-label", `Delete conversation ${conv.title}`);
            delBtn.addEventListener("click", async (event) => {
                event.stopPropagation();
                if (!window.confirm(`Delete conversation "${conv.title}"?`)) return;
                try {
                    await deleteConversation(conv.id);
                    if (state.activeConversationId === conv.id) {
                        startNewConversationUI();
                    }
                    await loadConversations();
                } catch (err) {
                    alert(`Could not delete conversation: ${err.message}`);
                }
            });

            row.append(openBtn, delBtn);
            listEl.appendChild(row);
        });
    }

    function startNewConversationUI() {
        state.activeConversationId = null;
        const messagesEl = document.getElementById("chat-messages");
        if (messagesEl) messagesEl.replaceChildren();
        const placeholder = document.getElementById("chat-placeholder");
        if (placeholder) placeholder.classList.remove("hidden");
        renderConversationList();
    }

    async function openConversation(conversationId) {
        try {
            const conv = await getConversation(conversationId);
            state.activeConversationId = conv.id;
            state.selectedDocumentIds = Array.isArray(conv.document_ids) ? [...conv.document_ids] : [];
            renderAssistantDocSelector();
            renderConversationList();

            const messagesEl = document.getElementById("chat-messages");
            const placeholder = document.getElementById("chat-placeholder");
            if (!messagesEl) return;
            messagesEl.replaceChildren();
            const msgs = conv.messages || [];
            if (!msgs.length) {
                if (placeholder) placeholder.classList.remove("hidden");
            } else {
                if (placeholder) placeholder.classList.add("hidden");
                msgs.forEach((m) => {
                    appendRichChatMessage(
                        m.content,
                        m.role === "user" ? "user" : "ai",
                        m.sources || [],
                        Boolean(m.is_error)
                    );
                });
            }
        } catch (error) {
            console.error("Could not open conversation:", error);
        }
    }

    // =========================================================================
    // 2.5 SAFE MARKDOWN RENDERER (XSS-safe DOM nodes, zero innerHTML)
    // =========================================================================

    function appendInlineFormatted(parent, text, onCitationClick) {
        // Matches: [Source N], **bold**, *italic*, `code`, [label](https://...)
        const tokenRegex = /(\[Source\s+(\d+(?:\s*,\s*\d+)*)\]|\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(?<!\*)\*([^*\n]+)\*(?!\*))/gi;
        let lastIndex = 0;
        let match;

        while ((match = tokenRegex.exec(text)) !== null) {
            if (match.index > lastIndex) {
                parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
            }
            if (match[2]) {
                // [Source 1] or [Source 1, 2]
                const nums = match[2].split(",").map((n) => n.trim()).filter(Boolean);
                nums.forEach((num, idx) => {
                    const chip = el("button", "inline-citation-chip", `Source ${num}`);
                    chip.type = "button";
                    chip.title = `Jump to Source ${num}`;
                    if (typeof onCitationClick === "function") {
                        chip.addEventListener("click", () => onCitationClick(Number(num)));
                    }
                    parent.appendChild(chip);
                    if (idx < nums.length - 1) parent.appendChild(document.createTextNode(" "));
                });
            } else if (match[3] || match[4]) {
                const strong = document.createElement("strong");
                strong.textContent = match[3] || match[4];
                parent.appendChild(strong);
            } else if (match[5]) {
                const code = document.createElement("code");
                code.className = "md-inline-code";
                code.textContent = match[5];
                parent.appendChild(code);
            } else if (match[6] && match[7]) {
                const link = document.createElement("a");
                link.href = match[7];
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                link.className = "md-link";
                link.textContent = match[6];
                parent.appendChild(link);
            } else if (match[8]) {
                const em = document.createElement("em");
                em.textContent = match[8];
                parent.appendChild(em);
            }
            lastIndex = tokenRegex.lastIndex;
        }
        if (lastIndex < text.length) {
            parent.appendChild(document.createTextNode(text.slice(lastIndex)));
        }
    }

    function isTableSeparator(line) {
        return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line.trim());
    }

    function splitTableRow(line) {
        return line
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
    }

    function renderSafeMarkdown(container, rawText, onCitationClick) {
        container.replaceChildren();
        const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
        if (!text) return;

        const lines = text.split("\n");
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];
            const trimmed = line.trim();

            if (!trimmed) {
                i += 1;
                continue;
            }

            // Fenced code block
            if (trimmed.startsWith("```")) {
                const codeLines = [];
                i += 1;
                while (i < lines.length && !lines[i].trim().startsWith("```")) {
                    codeLines.push(lines[i]);
                    i += 1;
                }
                i += 1;
                const pre = el("pre", "md-code-block");
                const code = document.createElement("code");
                code.textContent = codeLines.join("\n");
                pre.appendChild(code);
                container.appendChild(pre);
                continue;
            }

            // Horizontal rule
            if (/^([-*_])\1{2,}$/.test(trimmed)) {
                container.appendChild(el("hr", "md-hr"));
                i += 1;
                continue;
            }

            // Heading (# .. ####)
            const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
            if (headingMatch) {
                const level = Math.min(headingMatch[1].length + 2, 6);
                const h = el(`h${level}`, `md-heading md-h${headingMatch[1].length}`);
                appendInlineFormatted(h, headingMatch[2].trim(), onCitationClick);
                container.appendChild(h);
                i += 1;
                continue;
            }

            // Markdown table
            if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
                const headerCells = splitTableRow(lines[i]);
                i += 2;
                const rows = [];
                while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
                    rows.push(splitTableRow(lines[i]));
                    i += 1;
                }
                const wrap = el("div", "md-table-wrap");
                const table = el("table", "md-table");
                const thead = document.createElement("thead");
                const trHead = document.createElement("tr");
                headerCells.forEach((cell) => {
                    const th = document.createElement("th");
                    appendInlineFormatted(th, cell, onCitationClick);
                    trHead.appendChild(th);
                });
                thead.appendChild(trHead);
                table.appendChild(thead);

                const tbody = document.createElement("tbody");
                rows.forEach((row) => {
                    const tr = document.createElement("tr");
                    for (let c = 0; c < headerCells.length; c++) {
                        const td = document.createElement("td");
                        appendInlineFormatted(td, row[c] || "", onCitationClick);
                        tr.appendChild(td);
                    }
                    tbody.appendChild(tr);
                });
                table.appendChild(tbody);
                wrap.appendChild(table);
                container.appendChild(wrap);
                continue;
            }

            // Blockquote
            if (trimmed.startsWith(">")) {
                const quoteLines = [];
                while (i < lines.length && lines[i].trim().startsWith(">")) {
                    quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
                    i += 1;
                }
                const bq = el("blockquote", "md-blockquote");
                appendInlineFormatted(bq, quoteLines.join(" "), onCitationClick);
                container.appendChild(bq);
                continue;
            }

            // Unordered list
            if (/^[-*•]\s+/.test(trimmed)) {
                const ul = el("ul", "md-list md-ul");
                while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
                    const li = document.createElement("li");
                    appendInlineFormatted(li, lines[i].trim().replace(/^[-*•]\s+/, ""), onCitationClick);
                    ul.appendChild(li);
                    i += 1;
                }
                container.appendChild(ul);
                continue;
            }

            // Ordered list
            if (/^\d+[.)]\s+/.test(trimmed)) {
                const ol = el("ol", "md-list md-ol");
                while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
                    const li = document.createElement("li");
                    appendInlineFormatted(li, lines[i].trim().replace(/^\d+[.)]\s+/, ""), onCitationClick);
                    ol.appendChild(li);
                    i += 1;
                }
                container.appendChild(ol);
                continue;
            }

            // Regular paragraph (group consecutive non-block lines)
            const paraLines = [];
            while (i < lines.length) {
                const curr = lines[i].trim();
                if (
                    !curr ||
                    curr.startsWith("#") ||
                    curr.startsWith("```") ||
                    curr.startsWith(">") ||
                    /^[-*•]\s+/.test(curr) ||
                    /^\d+[.)]\s+/.test(curr) ||
                    /^([-*_])\1{2,}$/.test(curr) ||
                    (curr.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
                ) {
                    break;
                }
                paraLines.push(curr);
                i += 1;
            }
            const p = el("p", "md-p");
            paraLines.forEach((pLine, idx) => {
                appendInlineFormatted(p, pLine, onCitationClick);
                if (idx < paraLines.length - 1) p.appendChild(document.createElement("br"));
            });
            container.appendChild(p);
        }
    }

    function appendRichChatMessage(message, sender, sources = [], isError = false) {
        const chatMessages = document.getElementById("chat-messages");
        if (!chatMessages) return;
        const placeholder = document.getElementById("chat-placeholder");
        if (placeholder) placeholder.classList.add("hidden");

        const article = el("article", `message ${sender === "user" ? "user-message" : "ai-message"}${isError ? " message-error" : ""}`);
        article.appendChild(el("span", "message-label", sender === "user" ? "You" : "InfoWeave AI"));

        const contentEl = el("div", `message-content${sender === "ai" && !isError ? " md-content" : ""}`);
        const sourceCardRefs = new Map();

        const jumpToCitation = (refNum) => {
            const target = sourceCardRefs.get(refNum);
            if (!target) return;
            const details = target.querySelector("details");
            if (details) details.open = true;
            target.classList.add("source-highlight");
            target.scrollIntoView({ behavior: "smooth", block: "nearest" });
            setTimeout(() => target.classList.remove("source-highlight"), 1800);
        };

        if (sender === "ai" && !isError) {
            renderSafeMarkdown(contentEl, message, jumpToCitation);
        } else {
            contentEl.textContent = message;
        }
        article.appendChild(contentEl);

        if (sender === "ai" && Array.isArray(sources) && sources.length) {
            const section = el("section", "source-section");
            section.appendChild(el("div", "source-heading", `SOURCES (${sources.length})`));
            sources.forEach((source, index) => {
                const refNum = source.reference || index + 1;
                const item = el("div", "source-item");
                item.dataset.sourceRef = String(refNum);
                sourceCardRefs.set(refNum, item);

                const topRow = el("div", "source-row-head");
                const refBadge = el("span", "source-ref-badge", `[${refNum}]`);
                const docName = el("strong", "source-filename", source.filename || "Unknown document");
                docName.title = source.filename || "Unknown document";
                topRow.append(refBadge, docName);

                if (source.document_id) {
                    const openDocBtn = el("button", "source-open-link", "Open document ↗");
                    openDocBtn.type = "button";
                    openDocBtn.addEventListener("click", () => {
                        const found = (window.documentsCache || []).find((d) => d.id === source.document_id);
                        if (found && typeof showDocumentDetails === "function") {
                            showDocumentDetails(found);
                        } else {
                            navigateTo("documents");
                        }
                    });
                    topRow.appendChild(openDocBtn);
                }

                const metaParts = [];
                if (source.page_number) metaParts.push(`Page ${source.page_number}`);
                metaParts.push(`Passage ${source.chunk_id ?? "—"}`);
                if (typeof source.similarity_score === "number") {
                    metaParts.push(`${Math.round(source.similarity_score * 100)}% match`);
                }
                const metaRow = el("div", "source-meta-row", metaParts.join(" · "));

                item.append(topRow, metaRow);

                if (source.relevant_text) {
                    const details = el("details", "source-details");
                    const summary = el("summary", "", "Show source excerpt");
                    const passage = el("p", "source-passage", source.relevant_text);
                    details.append(summary, passage);
                    item.appendChild(details);
                }
                section.appendChild(item);
            });
            article.appendChild(section);
        }

        chatMessages.appendChild(article);
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    async function handleEnhancedChatSubmit(event) {
        event.preventDefault();
        const input = document.getElementById("chat-input");
        const send = document.getElementById("send-button");
        const question = input.value.trim();
        if (!question) return;

        input.value = "";
        input.disabled = true;
        send.disabled = true;
        send.querySelector("span:first-child").textContent = "Thinking";
        appendRichChatMessage(question, "user");

        const loading = document.createElement("div");
        loading.className = "chat-loading";
        loading.innerHTML =
            '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Searching selected documents & generating answer…</span>';
        document.getElementById("chat-messages").appendChild(loading);

        try {
            if (!state.activeConversationId) {
                const created = await createConversation(
                    question.length > 60 ? `${question.slice(0, 60)}…` : question,
                    state.selectedDocumentIds
                );
                state.activeConversationId = created.id;
            }
            const response = await sendConversationMessage(
                state.activeConversationId,
                question,
                5,
                state.selectedDocumentIds
            );
            const assistantMsg = response.assistant_message || {};
            appendRichChatMessage(
                assistantMsg.content || "The backend did not return an answer.",
                "ai",
                assistantMsg.sources || []
            );
            await loadConversations();
            loadDashboardAnalytics();
        } catch (error) {
            appendRichChatMessage(
                `I couldn't answer that just now: ${error.message}`,
                "ai",
                [],
                true
            );
            console.error("Multi-doc RAG error:", error);
        } finally {
            loading.remove();
            input.disabled = false;
            send.disabled = false;
            send.querySelector("span:first-child").textContent = "Send";
            input.focus();
        }
    }

    // =========================================================================
    // 3. DOCUMENT SUMMARIES (Inside Document Detail Dialog)
    // =========================================================================

    function appendSummarySection(container, docItem) {
        const wrapper = el("section", "summary-panel");
        const header = el("div", "summary-panel-head");
        const titleWrap = el("div");
        titleWrap.append(
            el("p", "section-kicker", "AI SUMMARY"),
            el("h3", "", "Document summary")
        );
        const actions = el("div", "summary-actions");
        const copyBtn = el("button", "secondary-button compact-btn", "Copy");
        copyBtn.type = "button";
        const regenBtn = el("button", "secondary-button compact-btn", "Regenerate");
        regenBtn.type = "button";
        const askBtn = el("button", "secondary-button compact-btn", "Ask AI");
        askBtn.type = "button";
        askBtn.addEventListener("click", () => {
            document.getElementById("document-dialog").close();
            state.selectedDocumentIds = [docItem.id];
            renderAssistantDocSelector();
            startNewConversationUI();
            navigateTo("assistant");
            document.getElementById("chat-input").focus();
        });
        actions.append(askBtn, copyBtn, regenBtn);
        header.append(titleWrap, actions);

        const body = el("div", "summary-body");
        body.appendChild(el("p", "empty-state", "Loading summary…"));
        wrapper.append(header, body);
        container.appendChild(wrapper);

        let currentSummaryText = "";

        const renderSummary = (summary) => {
            body.replaceChildren();
            const status = summary.status || "pending";
            body.appendChild(
                el("span", `document-status status-${status === "completed" ? "indexed" : status === "processing" ? "processing" : "failed"}`, summaryStatusLabel(status))
            );
            if (summary.error_message) {
                body.appendChild(el("p", "feedback feedback-error", summary.error_message));
            }
            if (status !== "completed" && !summary.short_summary) {
                body.appendChild(
                    el("p", "empty-state", 'No summary generated yet. Click "Regenerate" to summarize using local Ollama.')
                );
                currentSummaryText = "";
                return;
            }

            const lines = [`Summary: ${docItem.filename}`];
            if (summary.short_summary) {
                body.append(el("h4", "", "Short summary"), el("p", "summary-text", summary.short_summary));
                lines.push(`\nShort summary:\n${summary.short_summary}`);
            }
            if (summary.detailed_summary) {
                body.append(el("h4", "", "Detailed summary"), el("p", "summary-text", summary.detailed_summary));
                lines.push(`\nDetailed summary:\n${summary.detailed_summary}`);
            }

            const listBlocks = [
                ["Key takeaways", summary.key_takeaways],
                ["Important people", summary.people],
                ["Organizations", summary.organizations],
                ["Important dates", summary.important_dates],
                ["Action items", summary.action_items],
                ["Financial information", summary.financial_info],
            ];
            listBlocks.forEach(([label, items]) => {
                if (!Array.isArray(items) || !items.length) return;
                body.appendChild(el("h4", "", label));
                const ul = el("ul", "summary-list");
                items.forEach((entry) => ul.appendChild(el("li", "", entry)));
                body.appendChild(ul);
                lines.push(`\n${label}:\n- ${items.join("\n- ")}`);
            });

            if (summary.model_name) {
                body.append(el("small", "summary-meta", `Generated with local model: ${summary.model_name}`));
            }
            currentSummaryText = lines.join("\n");
        };

        copyBtn.addEventListener("click", async () => {
            if (!currentSummaryText) return;
            try {
                await navigator.clipboard.writeText(currentSummaryText);
                copyBtn.textContent = "Copied!";
                setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
            } catch {
                copyBtn.textContent = "Copy failed";
                setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
            }
        });

        regenBtn.addEventListener("click", async () => {
            regenBtn.disabled = true;
            regenBtn.textContent = "Summarizing…";
            try {
                const result = await regenerateDocumentSummary(docItem.id);
                renderSummary(result.summary || {});
                loadDashboardAnalytics();
                if (typeof loadDocuments === "function") loadDocuments(document.getElementById("document-search")?.value || "");
            } catch (error) {
                body.replaceChildren(el("p", "feedback feedback-error", `Could not summarize: ${error.message}`));
            } finally {
                regenBtn.disabled = false;
                regenBtn.textContent = "Regenerate";
            }
        });

        getDocumentSummary(docItem.id)
            .then((result) => renderSummary(result.summary || {}))
            .catch((error) => {
                body.replaceChildren(el("p", "feedback feedback-error", `Could not load summary: ${error.message}`));
            });
    }

    // =========================================================================
    // 4. SMART TASK & DEADLINE MANAGER
    // =========================================================================

    async function loadTasks() {
        const search = document.getElementById("task-search")?.value || "";
        const status = document.getElementById("task-filter-status")?.value || "";
        const priority = document.getElementById("task-filter-priority")?.value || "";
        const due = document.getElementById("task-filter-due")?.value || "";
        try {
            const result = await listTasks({ search, status, priority, due });
            state.tasks = result.tasks || [];
            const sc = result.status_counts || {};
            const setText = (id, val) => {
                const node = document.getElementById(id);
                if (node) node.textContent = String(val ?? 0);
            };
            setText("task-stat-total", result.all_total ?? state.tasks.length);
            setText("task-stat-pending", sc.pending ?? 0);
            setText("task-stat-progress", sc.in_progress ?? 0);
            setText("task-stat-completed", sc.completed ?? 0);
            setText("task-stat-overdue", sc.overdue ?? 0);
            renderTasksView();
            checkDeadlineReminders();
        } catch (error) {
            const container = document.getElementById("task-list-container");
            if (container) {
                container.replaceChildren(el("p", "empty-state", `Could not load tasks: ${error.message}`));
            }
        }
    }

    function renderTasksView() {
        const container = document.getElementById("task-list-container");
        if (!container) return;
        container.replaceChildren();

        if (!state.tasks.length) {
            container.appendChild(
                el("p", "empty-state", 'No tasks match your filters. Click "Extract from docs" or "＋ New task" to get started.')
            );
            return;
        }

        if (state.taskView === "timeline") {
            renderTaskTimeline(container, state.tasks);
            return;
        }

        state.tasks.forEach((task) => {
            const card = el("article", `task-card priority-border-${task.priority}`);
            const main = el("div", "task-main");

            const titleRow = el("div", "task-title-row");
            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = task.status === "completed";
            check.className = "task-check";
            check.setAttribute("aria-label", `Mark "${task.title}" as completed`);
            check.addEventListener("change", async () => {
                try {
                    await updateTask(task.id, { status: check.checked ? "completed" : "pending" });
                    await loadTasks();
                    loadDashboardAnalytics();
                } catch (err) {
                    setInlineFeedback("task-feedback", `Could not update task: ${err.message}`, "error");
                }
            });

            const title = el("h3", task.status === "completed" ? "task-done-title" : "", task.title);
            const pBadge = el("span", `priority-badge priority-${task.priority}`, priorityLabel(task.priority));
            const sBadge = el("span", `document-status task-status-${task.status}`, statusLabel(task.status));
            titleRow.append(check, title, pBadge, sBadge);
            main.appendChild(titleRow);

            if (task.description) {
                main.appendChild(el("p", "task-desc", task.description));
            }

            const meta = el("div", "insight-meta task-meta");
            if (task.due_date) {
                meta.appendChild(el("span", task.status === "overdue" ? "due-overdue" : "", `Due: ${escapeDateLabel(task.due_date)}`));
            } else if (task.due_date_text) {
                meta.appendChild(el("span", "", `Date mentioned: ${task.due_date_text} (ambiguous)`));
            }
            if (task.assignee) meta.appendChild(el("span", "", `Assignee: ${task.assignee}`));
            if (task.organization) meta.appendChild(el("span", "", `Org: ${task.organization}`));
            if (task.project) meta.appendChild(el("span", "", `Project: ${task.project}`));
            if (task.is_manually_edited && task.source_type === "extracted") {
                meta.appendChild(el("span", "", "Edited"));
            }
            main.appendChild(meta);

            if (task.document_id) {
                const srcBtn = el("button", "source-reference", `Source: ${task.document_filename || "View document"}`);
                srcBtn.type = "button";
                srcBtn.addEventListener("click", () => {
                    const doc = (window.documentsCache || []).find((d) => d.id === task.document_id);
                    if (doc && typeof showDocumentDetails === "function") showDocumentDetails(doc);
                    else navigateTo("documents");
                });
                main.appendChild(srcBtn);
            }

            const controls = el("div", "task-controls");
            const statusSelect = document.createElement("select");
            statusSelect.className = "inline-select";
            statusSelect.setAttribute("aria-label", "Update task status");
            [
                ["pending", "Pending"],
                ["in_progress", "In Progress"],
                ["completed", "Completed"],
                ["overdue", "Overdue"],
            ].forEach(([val, lbl]) => {
                const opt = document.createElement("option");
                opt.value = val;
                opt.textContent = lbl;
                if (task.status === val) opt.selected = true;
                statusSelect.appendChild(opt);
            });
            statusSelect.addEventListener("change", async () => {
                try {
                    await updateTask(task.id, { status: statusSelect.value });
                    await loadTasks();
                    loadDashboardAnalytics();
                } catch (err) {
                    setInlineFeedback("task-feedback", `Status update failed: ${err.message}`, "error");
                }
            });

            const editBtn = el("button", "document-detail-button", "Edit");
            editBtn.type = "button";
            editBtn.addEventListener("click", () => openTaskDialog(task));

            const delBtn = el("button", "document-delete", "Delete");
            delBtn.type = "button";
            delBtn.addEventListener("click", async () => {
                if (!window.confirm(`Delete task "${task.title}"?`)) return;
                try {
                    await deleteTask(task.id);
                    setInlineFeedback("task-feedback", "Task deleted.", "success");
                    await loadTasks();
                    loadDashboardAnalytics();
                } catch (err) {
                    setInlineFeedback("task-feedback", `Could not delete task: ${err.message}`, "error");
                }
            });

            controls.append(statusSelect, editBtn, delBtn);
            card.append(main, controls);
            container.appendChild(card);
        });
    }

    function renderTaskTimeline(container, tasks) {
        const groups = new Map();
        tasks.forEach((task) => {
            const key = task.due_date || "Unscheduled";
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(task);
        });
        const sortedKeys = Array.from(groups.keys()).sort((a, b) => {
            if (a === "Unscheduled") return 1;
            if (b === "Unscheduled") return -1;
            return a.localeCompare(b);
        });

        const timeline = el("div", "task-timeline");
        sortedKeys.forEach((key) => {
            const section = el("div", "timeline-group");
            const dateHeader = el(
                "div",
                "timeline-date-label",
                key === "Unscheduled" ? "No explicit due date" : escapeDateLabel(key)
            );
            section.appendChild(dateHeader);
            const itemsWrap = el("div", "timeline-items");
            groups.get(key).forEach((task) => {
                const pill = el("div", `timeline-item priority-border-${task.priority}`);
                const text = el("div");
                text.append(
                    el("strong", task.status === "completed" ? "task-done-title" : "", task.title),
                    el(
                        "small",
                        "",
                        `${statusLabel(task.status)} · ${priorityLabel(task.priority)}${task.assignee ? ` · ${task.assignee}` : ""}${task.document_filename ? ` · ${task.document_filename}` : ""}`
                    )
                );
                const editBtn = el("button", "document-detail-button", "Edit");
                editBtn.type = "button";
                editBtn.addEventListener("click", () => openTaskDialog(task));
                pill.append(text, editBtn);
                itemsWrap.appendChild(pill);
            });
            section.appendChild(itemsWrap);
            timeline.appendChild(section);
        });
        container.appendChild(timeline);
    }

    function openTaskDialog(task = null) {
        state.editingTaskId = task ? task.id : null;
        const dialog = document.getElementById("task-dialog");
        const form = document.getElementById("task-form");
        if (!dialog || !form) return;

        document.getElementById("task-dialog-title").textContent = task ? "Edit task" : "Create task";
        form.elements.title.value = task?.title || "";
        form.elements.description.value = task?.description || "";
        form.elements.assignee.value = task?.assignee || "";
        form.elements.organization.value = task?.organization || "";
        form.elements.project.value = task?.project || "";
        form.elements.due_date.value = task?.due_date || "";
        form.elements.priority.value = task?.priority || "medium";
        form.elements.status.value = task?.status || "pending";

        // Populate document selector
        const docSelect = form.elements.document_id;
        docSelect.replaceChildren();
        const noneOpt = document.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "None (manual task)";
        docSelect.appendChild(noneOpt);
        (window.documentsCache || []).forEach((doc) => {
            const opt = document.createElement("option");
            opt.value = doc.id;
            opt.textContent = doc.filename;
            if (task?.document_id === doc.id) opt.selected = true;
            docSelect.appendChild(opt);
        });

        setInlineFeedback("task-form-feedback", "");
        dialog.showModal();
    }

    async function handleTaskFormSubmit(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const payload = {
            title: form.elements.title.value.trim(),
            description: form.elements.description.value.trim(),
            assignee: form.elements.assignee.value.trim() || null,
            organization: form.elements.organization.value.trim() || null,
            project: form.elements.project.value.trim() || null,
            due_date: form.elements.due_date.value || null,
            priority: form.elements.priority.value,
            status: form.elements.status.value,
            document_id: form.elements.document_id.value || null,
        };
        try {
            if (state.editingTaskId) {
                await updateTask(state.editingTaskId, payload);
                setInlineFeedback("task-feedback", "Task updated.", "success");
            } else {
                await createTask(payload);
                setInlineFeedback("task-feedback", "Task created.", "success");
            }
            document.getElementById("task-dialog").close();
            await loadTasks();
            loadDashboardAnalytics();
        } catch (error) {
            setInlineFeedback("task-form-feedback", error.message, "error");
        }
    }

    async function enableBrowserReminders() {
        if (!("Notification" in window)) {
            setInlineFeedback(
                "task-feedback",
                "This browser does not support desktop notifications. Reminders will still appear inside the app while open.",
                "warning"
            );
            return;
        }
        const permission = await Notification.requestPermission();
        if (permission === "granted") {
            setInlineFeedback(
                "task-feedback",
                "Deadline reminders enabled (works while this browser tab is open; offline devices do not receive background pushes).",
                "success"
            );
            checkDeadlineReminders(true);
        } else {
            setInlineFeedback(
                "task-feedback",
                "Notification permission was denied. Deadlines remain highlighted inside the Tasks page.",
                "warning"
            );
        }
    }

    async function checkDeadlineReminders(force = false) {
        if (!("Notification" in window) || Notification.permission !== "granted") return;
        try {
            const data = await getUpcomingTasks(3);
            const urgent = [...(data.overdue || []), ...(data.upcoming || [])];
            if (!urgent.length) return;
            const sent = new Set(JSON.parse(localStorage.getItem(REMINDER_SENT_KEY) || "[]"));
            let changed = false;
            urgent.slice(0, 3).forEach((task) => {
                const stamp = `${task.id}:${task.due_date}`;
                if (!force && sent.has(stamp)) return;
                new Notification(
                    task.status === "overdue" ? "InfoWeave Overdue Task" : "InfoWeave Upcoming Deadline",
                    {
                        body: `${task.title}${task.due_date ? ` (Due: ${escapeDateLabel(task.due_date)})` : ""}`,
                    }
                );
                sent.add(stamp);
                changed = true;
            });
            if (changed) localStorage.setItem(REMINDER_SENT_KEY, JSON.stringify(Array.from(sent).slice(-100)));
        } catch {
            // Silent when offline
        }
    }

    // =========================================================================
    // 5. KNOWLEDGE GRAPH
    // =========================================================================

    function initGraphViewer() {
        const canvas = document.getElementById("knowledge-graph-canvas");
        if (!canvas || !window.InfoWeaveGraph) return;
        if (!state.graphViewer) {
            state.graphViewer = new window.InfoWeaveGraph.KnowledgeGraphViewer(canvas, (node) => {
                selectGraphNode(node.id);
            });
        } else {
            state.graphViewer.resize();
        }
        renderGraphLegend();
    }

    function renderGraphLegend() {
        const legend = document.getElementById("graph-legend");
        if (!legend || !window.InfoWeaveGraph) return;
        legend.replaceChildren();
        Object.entries(window.InfoWeaveGraph.TYPE_COLORS).forEach(([key, cfg]) => {
            const chip = el("span", "graph-legend-item");
            const dot = el("i", "legend-dot");
            dot.style.background = cfg.stroke;
            chip.append(dot, document.createTextNode(cfg.label));
            legend.appendChild(chip);
        });
    }

    async function loadKnowledgeGraph() {
        initGraphViewer();
        const typeFilter = document.getElementById("graph-filter-type")?.value || "";
        const search = document.getElementById("graph-search")?.value || "";
        const emptyEl = document.getElementById("graph-empty");
        try {
            const data = await getKnowledgeGraph(typeFilter, search);
            const setText = (id, val) => {
                const node = document.getElementById(id);
                if (node) node.textContent = String(val ?? 0);
            };
            setText("graph-node-count", data.total_nodes ?? 0);
            setText("graph-edge-count", data.total_edges ?? 0);

            if (!data.nodes || !data.nodes.length) {
                if (emptyEl) emptyEl.hidden = false;
                if (state.graphViewer) state.graphViewer.setData([], []);
            } else {
                if (emptyEl) emptyEl.hidden = true;
                if (state.graphViewer) state.graphViewer.setData(data.nodes, data.edges || []);
            }
        } catch (error) {
            setInlineFeedback("graph-feedback", `Could not load graph: ${error.message}`, "error");
        }
    }

    async function selectGraphNode(entityId) {
        state.selectedEntityId = entityId;
        const panel = document.getElementById("graph-entity-detail");
        if (!panel) return;
        panel.replaceChildren(el("p", "empty-state", "Loading entity details…"));
        try {
            const detail = await getEntityDetail(entityId);
            const entity = detail.entity || {};
            panel.replaceChildren();
            panel.append(
                el("p", "section-kicker", String(entity.entity_type || "ENTITY").toUpperCase()),
                el("h3", "graph-detail-title", entity.name || "Unknown")
            );
            if (entity.description) panel.appendChild(el("p", "settings-note", entity.description));

            const addGroup = (heading, items, renderer) => {
                if (!items || !items.length) return;
                panel.appendChild(el("h4", "graph-detail-heading", heading));
                const list = el("div", "graph-detail-list");
                items.forEach((item) => list.appendChild(renderer(item)));
                panel.appendChild(list);
            };

            addGroup("Connected documents", detail.connected_documents, (doc) => {
                const btn = el("button", "graph-chip-link", doc.filename);
                btn.type = "button";
                btn.addEventListener("click", () => {
                    const found = (window.documentsCache || []).find((d) => d.id === doc.id);
                    if (found && typeof showDocumentDetails === "function") showDocumentDetails(found);
                    else navigateTo("documents");
                });
                return btn;
            });

            addGroup("Connected organizations", detail.connected_organizations, (org) => {
                const btn = el("button", "graph-chip-link", org.name);
                btn.type = "button";
                btn.addEventListener("click", () => {
                    state.graphViewer?.setSelected(org.id);
                    selectGraphNode(org.id);
                });
                return btn;
            });

            addGroup("Connected tasks", detail.connected_tasks, (task) => {
                const row = el("div", "graph-rel-row");
                row.append(
                    el("strong", "", task.title),
                    el("small", "", `${statusLabel(task.status)} · ${priorityLabel(task.priority)}`)
                );
                row.addEventListener("click", () => navigateTo("tasks"));
                return row;
            });

            addGroup("Relationships", (detail.relationships || []).slice(0, 15), (rel) => {
                const row = el("div", "graph-rel-row");
                const relLabel = String(rel.relation_type || "").replaceAll("_", " ");
                const dir = rel.direction === "outgoing" ? `→ ${rel.entity_name}` : `← ${rel.entity_name}`;
                row.append(el("strong", "", `${relLabel} ${dir}`), el("small", "", rel.entity_type));
                row.addEventListener("click", () => {
                    state.graphViewer?.setSelected(rel.entity_id);
                    selectGraphNode(rel.entity_id);
                });
                return row;
            });
        } catch (error) {
            panel.replaceChildren(el("p", "empty-state", `Could not load details: ${error.message}`));
        }
    }

    // =========================================================================
    // 6. SETTINGS CONNECTION STATUS & REMOTE API KEY
    // =========================================================================

    function updateConnectionDiagnostics(health) {
        const setText = (id, val) => {
            const node = document.getElementById(id);
            if (node) node.textContent = val;
        };
        setText("diag-api-url", API_BASE_URL);
        if (!health) {
            setText("diag-backend", "Offline / Unreachable");
            setText("diag-db", "Unknown");
            setText("diag-qdrant", "Unknown");
            setText("diag-ollama", "Unknown");
            return;
        }
        setText("diag-backend", `Healthy (v${health.version || "0.2.0"})`);
        setText("diag-db", health.database === "connected" ? "Connected (PostgreSQL)" : "Unavailable");
        setText(
            "diag-qdrant",
            health.qdrant === "connected" ? `Connected (${health.qdrant_vectors ?? 0} vectors)` : "Unavailable"
        );
        const ol = health.ollama || {};
        setText(
            "diag-ollama",
            ol.available
                ? `${ol.model} (${ol.model_available === false ? "not pulled" : "ready"})`
                : "Offline — start local Ollama"
        );
    }

    // =========================================================================
    // 7. INITIALIZE ALL FEATURE HANDLERS
    // =========================================================================

    function initializeFeatures() {
        // Overview dashboard filter
        document.getElementById("dashboard-range")?.addEventListener("change", loadDashboardAnalytics);

        // Assistant conversations & document scoping
        document.getElementById("new-conversation-btn")?.addEventListener("click", () => {
            startNewConversationUI();
            document.getElementById("chat-input")?.focus();
        });
        const chatForm = document.getElementById("chat-form");
        if (chatForm) {
            chatForm.addEventListener("submit", handleEnhancedChatSubmit);
        }

        // Tasks module controls
        document.getElementById("add-task-button")?.addEventListener("click", () => openTaskDialog(null));
        document.getElementById("extract-tasks-button")?.addEventListener("click", async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = "Extracting…";
            try {
                const res = await extractAllTasks();
                setInlineFeedback(
                    "task-feedback",
                    `Scanned ${res.documents_scanned} document(s): created ${res.created}, updated ${res.updated}, skipped ${res.skipped}.`,
                    "success"
                );
                await loadTasks();
                loadDashboardAnalytics();
            } catch (err) {
                setInlineFeedback("task-feedback", `Extraction failed: ${err.message}`, "error");
            } finally {
                btn.disabled = false;
                btn.textContent = "Extract from docs";
            }
        });
        document.getElementById("enable-reminders-button")?.addEventListener("click", enableBrowserReminders);
        document.getElementById("task-form")?.addEventListener("submit", handleTaskFormSubmit);
        let taskSearchTimer;
        document.getElementById("task-search")?.addEventListener("input", () => {
            clearTimeout(taskSearchTimer);
            taskSearchTimer = setTimeout(loadTasks, 220);
        });
        ["task-filter-status", "task-filter-priority", "task-filter-due"].forEach((id) => {
            document.getElementById(id)?.addEventListener("change", loadTasks);
        });
        document.getElementById("task-view-list")?.addEventListener("click", () => {
            state.taskView = "list";
            document.getElementById("task-view-list").classList.add("active");
            document.getElementById("task-view-timeline").classList.remove("active");
            renderTasksView();
        });
        document.getElementById("task-view-timeline")?.addEventListener("click", () => {
            state.taskView = "timeline";
            document.getElementById("task-view-timeline").classList.add("active");
            document.getElementById("task-view-list").classList.remove("active");
            renderTasksView();
        });

        // Knowledge Graph controls
        let graphSearchTimer;
        document.getElementById("graph-search")?.addEventListener("input", () => {
            clearTimeout(graphSearchTimer);
            graphSearchTimer = setTimeout(loadKnowledgeGraph, 220);
        });
        document.getElementById("graph-filter-type")?.addEventListener("change", loadKnowledgeGraph);
        document.getElementById("graph-rebuild-button")?.addEventListener("click", async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = "Rebuilding…";
            try {
                const res = await rebuildKnowledgeGraph();
                setInlineFeedback(
                    "graph-feedback",
                    `Graph synced: ${res.entities_count} entities and ${res.relationships_count} relationships.`,
                    "success"
                );
                await loadKnowledgeGraph();
                loadDashboardAnalytics();
            } catch (err) {
                setInlineFeedback("graph-feedback", `Rebuild failed: ${err.message}`, "error");
            } finally {
                btn.disabled = false;
                btn.textContent = "↻ Rebuild graph";
            }
        });
        document.getElementById("graph-zoom-in")?.addEventListener("click", () => state.graphViewer?.zoomBy(1.2));
        document.getElementById("graph-zoom-out")?.addEventListener("click", () => state.graphViewer?.zoomBy(0.82));
        document.getElementById("graph-reset")?.addEventListener("click", () => state.graphViewer?.resetView());

        // Intelligence page sync shortcut
        document.getElementById("sync-intelligence-btn")?.addEventListener("click", async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = "Syncing…";
            try {
                const [tRes, gRes] = await Promise.all([extractAllTasks(), rebuildKnowledgeGraph()]);
                setInlineFeedback(
                    "intelligence-feedback",
                    `Synced ${tRes.created} new task(s) and ${gRes.entities_count} graph entities.`,
                    "success"
                );
                loadDashboardAnalytics();
            } catch (err) {
                setInlineFeedback("intelligence-feedback", `Sync failed: ${err.message}`, "error");
            } finally {
                btn.disabled = false;
                btn.textContent = "Sync to Tasks & Graph";
            }
        });

        // Settings remote access API key form
        const keyInput = document.getElementById("remote-api-key-input");
        if (keyInput) keyInput.value = getApiAccessKey();
        document.getElementById("save-api-key-btn")?.addEventListener("click", async () => {
            setApiAccessKey(keyInput ? keyInput.value : "");
            setInlineFeedback("connection-feedback", "API access key saved for this session. Re-checking backend…", "");
            try {
                await checkBackendHealth();
                loadDashboardAnalytics();
                setInlineFeedback("connection-feedback", "Backend connected with your API key.", "success");
            } catch (err) {
                setInlineFeedback("connection-feedback", `Connection failed: ${err.message}`, "error");
            }
        });

        // Listen for health updates
        document.addEventListener("infoweave:health", (event) => {
            updateAssistantOllamaBadge(event.detail);
            updateConnectionDiagnostics(event.detail);
        });

        // Check reminders periodically while open (every 5 minutes)
        if (!state.reminderTimer) {
            state.reminderTimer = setInterval(() => checkDeadlineReminders(false), 5 * 60 * 1000);
        }

        // Initial load
        loadDashboardAnalytics();
        loadConversations(false);
        loadTasks();
    }

    window.InfoWeaveFeatures = {
        initializeFeatures,
        loadDashboardAnalytics,
        loadConversations,
        renderAssistantDocSelector,
        appendSummarySection,
        loadTasks,
        loadKnowledgeGraph,
        updateConnectionDiagnostics,
        updateAssistantOllamaBadge,
    };
})();
