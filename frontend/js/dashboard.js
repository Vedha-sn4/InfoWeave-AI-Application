const CHAT_STORAGE_KEY = "infoweave.chat.v1";
const LEGACY_INSIGHTS_KEY = "infoweave.insights.v1";
const SESSION_TOKEN_KEY = "infoweave.session-token";
let documentSearchTimeout;
let chatHistory = [];
let documentsCache = [];
let intelligenceItems = [];
let accountProfile = null;
let intelligenceAnchor = new Date();
let authMode = "login";

function initializeDashboard() {
    document.querySelectorAll("[data-page-link]").forEach((link) => {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            navigateTo(link.dataset.pageLink);
        });
    });
    document.querySelectorAll("[data-open-page]").forEach((button) => {
        button.addEventListener("click", () => navigateTo(button.dataset.openPage));
    });
    document.getElementById("profile-shortcut").addEventListener("click", () => navigateTo("settings"));
    window.addEventListener("hashchange", () => navigateTo(location.hash.slice(1) || "overview", false));

    const uploadButton = document.getElementById("upload-button");
    const browseButton = document.getElementById("browse-files");
    const fileInput = document.getElementById("document-input");
    const dropZone = document.getElementById("drop-zone");
    uploadButton.addEventListener("click", () => fileInput.click());
    browseButton.addEventListener("click", (event) => {
        event.stopPropagation();
        fileInput.click();
    });
    fileInput.addEventListener("change", () => {
        handleFiles(fileInput.files);
        fileInput.value = "";
    });
    dropZone.addEventListener("click", (event) => {
        if (event.target !== browseButton) fileInput.click();
    });
    dropZone.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInput.click();
        }
    });
    ["dragenter", "dragover"].forEach((name) => dropZone.addEventListener(name, (event) => {
        event.preventDefault();
        dropZone.classList.add("drag-over");
    }));
    ["dragleave", "drop"].forEach((name) => dropZone.addEventListener(name, (event) => {
        event.preventDefault();
        dropZone.classList.remove("drag-over");
    }));
    dropZone.addEventListener("drop", (event) => handleFiles(event.dataTransfer.files));

    document.getElementById("document-search").addEventListener("input", (event) => {
        clearTimeout(documentSearchTimeout);
        documentSearchTimeout = setTimeout(() => loadDocuments(event.target.value), 250);
    });
    document.getElementById("refresh-documents").addEventListener("click", () => {
        loadDocuments(document.getElementById("document-search").value);
    });
    if (!window.InfoWeaveFeatures) {
        document.getElementById("chat-form").addEventListener("submit", handleChatSubmission);
    }
    document.querySelectorAll(".suggestion-chip").forEach((button) => {
        button.addEventListener("click", () => {
            document.getElementById("chat-input").value = button.textContent;
            document.getElementById("chat-form").requestSubmit();
        });
    });
    document.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            navigateTo("documents");
            document.getElementById("document-search").focus();
        }
    });

    document.getElementById("intelligence-range").addEventListener("change", renderInsights);
    document.getElementById("intelligence-previous").addEventListener("click", () => shiftIntelligenceRange(-1));
    document.getElementById("intelligence-next").addEventListener("click", () => shiftIntelligenceRange(1));
    initializeSettings();
    if (!window.InfoWeaveFeatures) {
        restoreChatHistory();
    }
    if (window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.initializeFeatures();
    }
    navigateTo(location.hash.slice(1) || "overview", false);
    Promise.all([loadDocuments(), loadIntelligence()]).then(migrateLegacyInsights);
    updateIntelligencePeriod();
}

function navigateTo(page, updateHash = true) {
    const validPages = ["overview", "documents", "assistant", "tasks", "graph", "intelligence", "settings"];
    const selected = validPages.includes(page) ? page : "overview";
    document.querySelectorAll("[data-page]").forEach((section) => {
        const active = section.dataset.page === selected;
        section.hidden = !active;
        section.classList.toggle("active", active);
    });
    document.querySelectorAll("[data-page-link]").forEach((link) => {
        const active = link.dataset.pageLink === selected;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
    const titles = {
        overview: "Overview",
        documents: "Documents",
        assistant: "AI Assistant",
        tasks: "Tasks & Deadlines",
        graph: "Knowledge Graph",
        intelligence: "Intelligence",
        settings: "Settings"
    };
    document.getElementById("page-title").textContent = titles[selected];
    if (updateHash && location.hash !== `#${selected}`) history.replaceState(null, "", `#${selected}`);
    if (selected === "settings" && sessionStorage.getItem(SESSION_TOKEN_KEY)) loadAccountSettings();
    if (selected === "settings" && window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.updateConnectionDiagnostics(window.INFOWEAVE_HEALTH || null);
    }
    if (selected === "assistant" && window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.renderAssistantDocSelector();
        window.InfoWeaveFeatures.loadConversations(false);
    }
    if (selected === "tasks" && window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.loadTasks();
    }
    if (selected === "graph" && window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.loadKnowledgeGraph();
    }
    if (selected === "overview" && window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.loadDashboardAnalytics();
    }
}

function setFeedback(element, message, state = "") {
    element.textContent = message;
    element.className = `form-feedback ${state}`.trim();
}

function setDocumentFeedback(message, state = "") {
    const feedback = document.getElementById("document-feedback");
    feedback.textContent = message;
    feedback.className = `feedback ${state}`.trim();
}

function setUploadProgress(visible, percent = 0, label = "") {
    const wrapper = document.getElementById("upload-progress-wrap");
    wrapper.hidden = !visible;
    document.getElementById("upload-progress").value = percent;
    document.getElementById("upload-progress-percent").textContent = `${percent}%`;
    document.getElementById("upload-progress-label").textContent = label;
}

async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const uploadButton = document.getElementById("upload-button");
    const browseButton = document.getElementById("browse-files");
    uploadButton.disabled = true;
    browseButton.disabled = true;
    try {
        for (const file of files) await uploadAndProcessFile(file);
    } finally {
        uploadButton.disabled = false;
        browseButton.disabled = false;
        uploadButton.textContent = "＋ Add documents";
        setUploadProgress(false);
    }
}

async function uploadAndProcessFile(file) {
    const extension = file.name.split(".").pop().toLowerCase();
    if (!["pdf", "docx", "txt"].includes(extension)) {
        setDocumentFeedback(`${file.name}: only PDF, DOCX and TXT files are supported.`, "feedback-error");
        return;
    }
    if (file.size > 10 * 1024 * 1024) {
        setDocumentFeedback(`${file.name}: files must be 10 MB or smaller.`, "feedback-error");
        return;
    }
    document.getElementById("upload-button").textContent = "Adding document…";
    setUploadProgress(true, 3, `Reading ${file.name}…`);
    setDocumentFeedback(`Preparing ${file.name} for indexing…`);

    try {
        const extracted = await uploadDocument(file);
        const indexed = await indexDocument(file, (percent) => {
            setUploadProgress(true, Math.min(90, 8 + Math.round(percent * 0.78)), `Uploading and indexing ${file.name}…`);
        });
        setUploadProgress(true, 92, `Extracting details from ${file.name}…`);
        let feedback = indexed.already_indexed ? `${file.name} was already indexed.` : `${file.name} indexed successfully.`;
        let state = "feedback-success";
        try {
            const analysis = await analyzeDocumentText(extracted.extracted_text);
            await saveIntelligence(indexed.document_id, analysis);
            feedback += " Personal intelligence saved.";
        } catch (error) {
            feedback += ` Intelligence could not be saved: ${error.message}`;
            state = "feedback-warning";
            console.error("Could not save document intelligence:", error);
        }
        setUploadProgress(true, 100, "Complete");
        setDocumentFeedback(feedback, state);
        await Promise.all([loadDocuments(document.getElementById("document-search").value), loadIntelligence()]);
        if (window.InfoWeaveFeatures) {
            window.InfoWeaveFeatures.loadDashboardAnalytics();
            window.InfoWeaveFeatures.loadTasks();
        }
    } catch (error) {
        setDocumentFeedback(`Could not add ${file.name}: ${error.message}`, "feedback-error");
        console.error("Document upload/indexing error:", error);
        await loadDocuments(document.getElementById("document-search").value);
    }
}

async function loadDocuments(search = "") {
    const list = document.getElementById("recent-documents");
    list.replaceChildren(makeParagraph("Loading your library…", "empty-state"));
    try {
        const result = await listDocuments();
        documentsCache = result.documents || [];
        window.documentsCache = documentsCache;
        updateDashboardStats(result);
        const normalizedSearch = search.trim().toLocaleLowerCase();
        renderDocuments(normalizedSearch
            ? documentsCache.filter((item) => item.filename.toLocaleLowerCase().includes(normalizedSearch))
            : documentsCache);
        renderOverviewDocuments(documentsCache);
        if (window.InfoWeaveFeatures) {
            window.InfoWeaveFeatures.renderAssistantDocSelector();
        }
    } catch (error) {
        documentsCache = [];
        window.documentsCache = [];
        list.replaceChildren(makeParagraph(`Could not load documents: ${error.message}`, "empty-state"));
        document.getElementById("document-count").textContent = "—";
        document.getElementById("processed-count").textContent = "—";
        document.getElementById("overview-documents").replaceChildren(makeParagraph("Document history is unavailable.", "empty-state"));
        setDocumentFeedback("Document history is unavailable. Check the backend connection.", "feedback-error");
        console.error("Document history error:", error);
    }
    try {
        updateKnowledgeStatus(await getKnowledgeStatus());
    } catch (error) {
        updateKnowledgeStatus(null);
        console.error("Knowledge base status error:", error);
    }
}

function updateDashboardStats(result) {
    const documents = result.documents || [];
    document.getElementById("document-count").textContent = String(result.document_count ?? documents.length);
    document.getElementById("processed-count").textContent = String(
        documents.filter((document) => document.processing_status === "indexed").length
    );
    document.getElementById("document-stat-foot").textContent = `${result.total ?? documents.length} shown in your library`;
    const latest = documents.find((document) => document.uploaded_at);
    document.getElementById("recent-upload-value").textContent = latest ? formatDate(latest.uploaded_at) : "—";
    const recentDetail = document.getElementById("recent-upload-detail");
    recentDetail.textContent = latest ? latest.filename : (documents.length ? "Upload date unavailable" : "No recent uploads");
    recentDetail.title = latest ? latest.filename : "";
}

function updateKnowledgeStatus(status) {
    const statusElement = document.getElementById("ai-memory-status");
    const detailElement = document.getElementById("knowledge-detail");
    const healthy = Boolean(status && status.success);
    statusElement.textContent = healthy ? "Online" : "Unavailable";
    statusElement.classList.toggle("text-error", !healthy);
    detailElement.textContent = healthy ? `${status.vectors_count ?? "—"} indexed passages` : "Knowledge base could not be reached";
}

function renderDocuments(documents) {
    const container = document.getElementById("recent-documents");
    container.replaceChildren();
    if (!documents.length) {
        container.appendChild(makeParagraph(
            document.getElementById("document-search").value
                ? "No documents match that search."
                : "Your library is empty. Add a document to get started.",
            "empty-state"
        ));
        return;
    }
    documents.forEach((item) => {
        const card = document.createElement("article");
        card.className = "document-card";
        const icon = document.createElement("div");
        icon.className = `document-icon file-${item.file_type || "doc"}`;
        icon.textContent = (item.file_type || "DOC").toUpperCase().slice(0, 4);
        icon.setAttribute("aria-hidden", "true");
        const info = document.createElement("div");
        info.className = "document-info";
        const title = document.createElement("h3");
        title.textContent = item.filename;
        title.title = item.filename;
        const detail = document.createElement("p");
        detail.textContent = `${item.uploaded_at ? formatDate(item.uploaded_at) : "Date unavailable"} · ${formatFileSize(item.file_size)} · ${item.chunk_count || 0} passages`;
        info.append(title, detail);
        const status = document.createElement("span");
        status.className = `document-status status-${item.processing_status}`;
        status.textContent = formatProcessingStatus(item.processing_status);
        const detailButton = document.createElement("button");
        detailButton.className = "document-detail-button";
        detailButton.type = "button";
        detailButton.textContent = "Details";
        detailButton.addEventListener("click", () => showDocumentDetails(item));
        const remove = document.createElement("button");
        remove.className = "document-delete";
        remove.type = "button";
        remove.textContent = "Delete";
        remove.disabled = ["processing", "deleting"].includes(item.processing_status);
        remove.setAttribute("aria-label", `Delete ${item.filename}`);
        remove.addEventListener("click", () => handleDocumentDelete(item, remove));
        card.append(icon, info, status, detailButton, remove);
        container.appendChild(card);
    });
}

function renderOverviewDocuments(documents) {
    const container = document.getElementById("overview-documents");
    container.replaceChildren();
    const recent = documents.slice(0, 4);
    if (!recent.length) {
        container.appendChild(makeParagraph("No uploads yet. Add a document to get started.", "empty-state"));
        return;
    }
    recent.forEach((item) => {
        const row = document.createElement("div");
        row.className = "overview-document";
        const badge = document.createElement("span");
        badge.className = "file-badge";
        badge.textContent = (item.file_type || "DOC").toUpperCase();
        const info = document.createElement("div");
        const filename = document.createElement("strong");
        filename.textContent = item.filename;
        const uploaded = document.createElement("small");
        uploaded.textContent = item.uploaded_at ? formatDate(item.uploaded_at) : "Upload date unavailable";
        info.append(filename, uploaded);
        row.append(badge, info);
        row.addEventListener("click", () => showDocumentDetails(item));
        row.tabIndex = 0;
        container.appendChild(row);
    });
}

function showDocumentDetails(item) {
    const container = document.getElementById("document-detail-content");
    container.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = item.filename;
    const grid = document.createElement("div");
    grid.className = "detail-grid";
    [
        ["Type", (item.file_type || "Unknown").toUpperCase()],
        ["Size", formatFileSize(item.file_size)],
        ["Uploaded", item.uploaded_at ? formatDate(item.uploaded_at) : "Unavailable"],
        ["Status", formatProcessingStatus(item.processing_status)],
        ["Indexed passages", String(item.chunk_count || 0)],
        ["Pages", item.page_count ? String(item.page_count) : "—"],
        ["Summary status", item.summary_status || "pending"],
        ["Document reference", item.id]
    ].forEach(([label, value]) => {
        const cell = document.createElement("div");
        const key = document.createElement("small");
        key.textContent = label;
        const content = document.createElement("strong");
        content.textContent = value;
        cell.append(key, content);
        grid.appendChild(cell);
    });
    container.append(title, grid);
    if (window.InfoWeaveFeatures) {
        window.InfoWeaveFeatures.appendSummarySection(container, item);
    }
    document.getElementById("document-dialog").showModal();
}

async function handleDocumentDelete(item, button) {
    if (!window.confirm(`Delete "${item.filename}" and remove it from AI search?`)) return;
    button.disabled = true;
    button.textContent = "Deleting…";
    try {
        await deleteDocument(item.id);
        setDocumentFeedback(`${item.filename} was deleted.`, "feedback-success");
        await Promise.all([loadDocuments(document.getElementById("document-search").value), loadIntelligence()]);
        if (window.InfoWeaveFeatures) {
            window.InfoWeaveFeatures.loadDashboardAnalytics();
            window.InfoWeaveFeatures.loadTasks();
        }
    } catch (error) {
        button.disabled = false;
        button.textContent = "Delete";
        setDocumentFeedback(`Could not delete ${item.filename}: ${error.message}`, "feedback-error");
        console.error("Document deletion error:", error);
    }
}

function formatFileSize(size) {
    if (!Number.isFinite(size) || size <= 0) return "Size unavailable";
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatProcessingStatus(status) {
    return ({ indexed: "Ready", processing: "Processing", failed: "Failed", deleting: "Deleting" })[status] || status || "Unknown";
}

function makeParagraph(text, className = "") {
    const node = document.createElement("p");
    node.className = className;
    node.textContent = text;
    return node;
}

function restoreChatHistory() {
    try {
        const saved = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) || "[]");
        chatHistory = Array.isArray(saved) ? saved.slice(-40) : [];
    } catch (error) {
        console.error("Could not restore chat history:", error);
        chatHistory = [];
    }
    chatHistory.forEach((message) => addChatMessage(message.content, message.role, message.sources || [], message.error || false));
}

function saveChatHistory() {
    try {
        localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chatHistory.slice(-40)));
    } catch (error) {
        document.querySelector(".chat-disclaimer").textContent = `Conversation history could not be saved in this browser: ${error.message}`;
        console.error("Could not save chat history:", error);
    }
}

function addChatMessage(message, sender, sources = [], isError = false) {
    const chatMessages = document.getElementById("chat-messages");
    document.getElementById("chat-placeholder").classList.add("hidden");
    const article = document.createElement("article");
    article.className = `message ${sender === "user" ? "user-message" : "ai-message"}${isError ? " message-error" : ""}`;
    const label = document.createElement("span");
    label.className = "message-label";
    label.textContent = sender === "user" ? "You" : "InfoWeave AI";
    const content = document.createElement("div");
    content.className = "message-content";
    content.textContent = message;
    article.append(label, content);
    if (sender === "ai" && sources.length) {
        const section = document.createElement("section");
        section.className = "source-section";
        const heading = document.createElement("div");
        heading.className = "source-heading";
        heading.textContent = "SOURCES";
        section.appendChild(heading);
        sources.forEach((source, index) => {
            const item = document.createElement("div");
            item.className = "source-item";
            const filename = document.createElement("strong");
            filename.textContent = source.filename || "Unknown document";
            const reference = document.createElement("span");
            reference.textContent = `Reference ${index + 1} · Passage ${source.chunk_id ?? "—"}`;
            item.append(filename, reference);
            if (source.relevant_text) {
                const details = document.createElement("details");
                details.className = "source-details";
                const summary = document.createElement("summary");
                summary.textContent = "Show source passage";
                const passage = document.createElement("p");
                passage.className = "source-passage";
                passage.textContent = source.relevant_text;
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

async function handleChatSubmission(event) {
    event.preventDefault();
    const input = document.getElementById("chat-input");
    const send = document.getElementById("send-button");
    const question = input.value.trim();
    if (!question) return;
    chatHistory.push({ role: "user", content: question });
    chatHistory = chatHistory.slice(-40);
    saveChatHistory();
    addChatMessage(question, "user");
    input.value = "";
    input.disabled = true;
    send.disabled = true;
    send.querySelector("span:first-child").textContent = "Thinking";
    const loading = document.createElement("div");
    loading.className = "chat-loading";
    loading.innerHTML = '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Searching your documents…</span>';
    document.getElementById("chat-messages").appendChild(loading);
    try {
        const result = await askAIQuestion(question, 5);
        const answer = result.answer || "The backend did not return an answer.";
        const sources = Array.isArray(result.sources) ? result.sources : [];
        chatHistory.push({ role: "ai", content: answer, sources });
        chatHistory = chatHistory.slice(-40);
        saveChatHistory();
        addChatMessage(answer, "ai", sources);
    } catch (error) {
        const message = `I couldn't answer that just now: ${error.message}`;
        chatHistory.push({ role: "ai", content: message, sources: [], error: true });
        chatHistory = chatHistory.slice(-40);
        saveChatHistory();
        addChatMessage(message, "ai", [], true);
        console.error("AI chat error:", error);
    } finally {
        loading.remove();
        input.disabled = false;
        send.disabled = false;
        send.querySelector("span:first-child").textContent = "Send";
        input.focus();
    }
}

async function loadIntelligence() {
    try {
        const result = await getIntelligence();
        intelligenceItems = Array.isArray(result.items) ? result.items : [];
        renderInsights();
        renderOverviewInsights();
    } catch (error) {
        intelligenceItems = [];
        renderInsights();
        document.getElementById("overview-insights").replaceChildren(makeParagraph(`Insights unavailable: ${error.message}`, "empty-state"));
        console.error("Intelligence history error:", error);
    }
}

async function migrateLegacyInsights() {
    let saved;
    try {
        saved = JSON.parse(localStorage.getItem(LEGACY_INSIGHTS_KEY) || "[]");
    } catch (error) {
        console.error("Could not read previously saved insights:", error);
        return;
    }
    if (!Array.isArray(saved) || !saved.length) return;
    const storedIds = new Set(intelligenceItems.map((item) => item.document_id));
    const documentIds = new Set(documentsCache.map((item) => item.id));
    let migrated = false;
    for (const entry of saved) {
        if (!entry.document_id || !entry.analysis || storedIds.has(entry.document_id) || !documentIds.has(entry.document_id)) continue;
        try {
            await saveIntelligence(entry.document_id, entry.analysis);
            storedIds.add(entry.document_id);
            migrated = true;
        } catch (error) {
            console.error(`Could not migrate insights for ${entry.filename || entry.document_id}:`, error);
        }
    }
    if (migrated) await loadIntelligence();
}

function shiftIntelligenceRange(direction) {
    const range = document.getElementById("intelligence-range").value;
    const days = range === "all" ? 30 : Number(range);
    intelligenceAnchor.setDate(intelligenceAnchor.getDate() + direction * days);
    updateIntelligencePeriod();
    renderInsights();
}

function updateIntelligencePeriod() {
    const range = document.getElementById("intelligence-range").value;
    const previous = document.getElementById("intelligence-previous");
    const next = document.getElementById("intelligence-next");
    if (range === "all") {
        document.getElementById("intelligence-period").textContent = "All time";
        previous.disabled = true;
        next.disabled = true;
        return;
    }
    previous.disabled = false;
    next.disabled = false;
    const end = new Date(intelligenceAnchor);
    end.setDate(end.getDate() + Number(range) - 1);
    document.getElementById("intelligence-period").textContent =
        `${intelligenceAnchor.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${end.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function visibleInRange(item, range) {
    if (range === "all") return true;
    const end = new Date(intelligenceAnchor);
    end.setDate(end.getDate() + Number(range));
    const dated = item.parsed_date || item.deadline;
    const date = dated ? new Date(dated) : new Date(item.uploaded_at || item.analyzed_at);
    if (Number.isNaN(date.getTime())) return false;
    return date >= startOfDay(intelligenceAnchor) && date < startOfDay(end);
}

function startOfDay(date) {
    const result = new Date(date);
    result.setHours(0, 0, 0, 0);
    return result;
}

function renderInsights() {
    updateIntelligencePeriod();
    const range = document.getElementById("intelligence-range").value;
    const people = [];
    const dates = [];
    const tasks = [];
    const money = [];
    intelligenceItems.forEach((entry) => {
        const analysis = entry.analysis || {};
        (analysis.entities || [])
            .filter((entity) => ["PERSON", "PER", "ORG"].includes(entity.label))
            .forEach((entity) => people.push({ ...entity, filename: entry.filename, document_id: entry.document_id, uploaded_at: entry.uploaded_at, analyzed_at: entry.analyzed_at, kind: entity.label === "ORG" ? "Organization" : "Person" }));
        (analysis.dates || []).forEach((item) => dates.push({ ...item, filename: entry.filename, document_id: entry.document_id, uploaded_at: entry.uploaded_at, analyzed_at: entry.analyzed_at }));
        [...(analysis.tasks || []), ...(analysis.events || [])].forEach((item) => tasks.push({ ...item, filename: entry.filename, document_id: entry.document_id, uploaded_at: entry.uploaded_at, analyzed_at: entry.analyzed_at, kind: item.type === "EVENT" ? "Event" : "Task" }));
        (analysis.money || []).forEach((item) => money.push({ ...item, filename: entry.filename, document_id: entry.document_id, uploaded_at: entry.uploaded_at, analyzed_at: entry.analyzed_at }));
    });
    const inRange = (items) => items.filter((item) => visibleInRange(item, range));
    const sortedDates = inRange(dates).sort((left, right) => {
        if (left.parsed_date && right.parsed_date) return left.parsed_date.localeCompare(right.parsed_date);
        if (left.parsed_date) return -1;
        if (right.parsed_date) return 1;
        return String(left.text).localeCompare(String(right.text));
    });
    const sortedTasks = inRange(tasks).sort((left, right) => {
        const leftDate = left.deadline_date || left.deadline || "";
        const rightDate = right.deadline_date || right.deadline || "";
        return leftDate.localeCompare(rightDate) || left.text.localeCompare(right.text);
    });
    renderInsightList("people-insights", inRange(people), "No people or organizations found in this period.");
    renderInsightList("date-insights", sortedDates, "No dates or deadlines found in this period.");
    renderInsightList("task-insights", sortedTasks, "No complete tasks or events found in this period.");
    renderInsightList("money-insights", inRange(money), "No monetary values found in this period.");
    document.getElementById("people-count").textContent = String(inRange(people).length);
    document.getElementById("date-count").textContent = String(sortedDates.length);
    document.getElementById("task-count").textContent = String(sortedTasks.length);
    document.getElementById("money-count").textContent = String(inRange(money).length);
}

function renderInsightList(elementId, entries, emptyMessage) {
    const container = document.getElementById(elementId);
    container.replaceChildren();
    if (!entries.length) {
        container.appendChild(makeParagraph(emptyMessage, "insight-empty"));
        return;
    }
    entries.slice(0, 20).forEach((entry) => {
        const row = document.createElement("article");
        row.className = "insight-item";
        const text = document.createElement("span");
        text.className = "insight-item-text";
        if (entry.kind) {
            const kindBadge = document.createElement("span");
            kindBadge.className = "insight-kind-label";
            kindBadge.textContent = entry.kind;
            text.appendChild(kindBadge);
            text.appendChild(document.createTextNode(entry.text || ""));
        } else {
            text.textContent = entry.text || "";
        }
        row.appendChild(text);
        if (entry.context && entry.context !== entry.text) {
            const context = document.createElement("span");
            context.className = "insight-context";
            context.textContent = entry.context;
            row.appendChild(context);
        }
        const metadata = [];
        if (entry.description && entry.kind && (entry.kind === "Person" || entry.kind === "Organization")) metadata.push(entry.description);
        if (entry.role) metadata.push(`Role: ${entry.role}`);
        if (entry.assignee) metadata.push(`Assignee: ${entry.assignee}`);
        if (entry.deadline) metadata.push(`Deadline: ${entry.deadline}`);
        if (entry.related_people && entry.related_people.length) metadata.push(`Related: ${entry.related_people.join(", ")}`);
        if (entry.related_entities && entry.related_entities.length) metadata.push(`Related: ${entry.related_entities.join(", ")}`);
        if (entry.related_tasks && entry.related_tasks.length) metadata.push(`Related: ${entry.related_tasks.join("; ")}`);
        if (metadata.length) {
            const meta = document.createElement("div");
            meta.className = "insight-meta";
            metadata.forEach((value) => {
                const label = document.createElement("span");
                label.textContent = value;
                meta.appendChild(label);
            });
            row.appendChild(meta);
        }
        const source = document.createElement("button");
        source.className = "source-reference";
        source.type = "button";
        source.textContent = `Source: ${entry.filename || "Unknown document"}`;
        source.addEventListener("click", () => {
            const documentItem = documentsCache.find((item) => item.id === entry.document_id);
            if (documentItem) showDocumentDetails(documentItem);
            else navigateTo("documents");
        });
        row.appendChild(source);
        container.appendChild(row);
    });
}

function renderOverviewInsights() {
    const container = document.getElementById("overview-insights");
    container.replaceChildren();
    const items = [];
    intelligenceItems.forEach((entry) => {
        const analysis = entry.analysis || {};
        (analysis.tasks || []).forEach((item) => items.push({ ...item, filename: entry.filename, label: "Task" }));
        (analysis.dates || []).forEach((item) => items.push({ ...item, filename: entry.filename, label: "Date" }));
        (analysis.money || []).forEach((item) => items.push({ ...item, filename: entry.filename, label: "Amount" }));
    });
    if (!items.length) {
        container.appendChild(makeParagraph("Insights will appear after a document is analyzed.", "empty-state"));
        return;
    }
    items.slice(0, 4).forEach((item) => {
        const row = document.createElement("div");
        row.className = "overview-insight";
        const icon = document.createElement("span");
        icon.textContent = item.label === "Task" ? "✓" : item.label === "Date" ? "◷" : "¤";
        const content = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = `${item.label}: ${item.text}`;
        const source = document.createElement("small");
        source.textContent = item.filename;
        content.append(title, source);
        row.append(icon, content);
        container.appendChild(row);
    });
}

function initializeSettings() {
    const authForm = document.getElementById("auth-form");
    authForm.addEventListener("submit", handleAuthentication);
    document.getElementById("auth-mode-toggle").addEventListener("click", toggleAuthMode);
    document.getElementById("profile-form").addEventListener("submit", saveProfile);
    document.getElementById("account-form").addEventListener("submit", saveLoginEmail);
    document.getElementById("password-form").addEventListener("submit", handlePasswordChange);
    document.getElementById("delete-account-form").addEventListener("submit", handleAccountDeletion);
    document.getElementById("logout-button").addEventListener("click", handleLogout);
    document.getElementById("profile-picture-input").addEventListener("change", handleProfilePicture);
    populateTimeZones();
    setAuthMode("login");
    if (sessionStorage.getItem(SESSION_TOKEN_KEY)) loadAccountSettings();
}

function setAuthMode(mode) {
    authMode = mode;
    const isRegister = mode === "register";
    document.getElementById("auth-title").textContent = isRegister ? "Create your account" : "Sign in to your account";
    document.getElementById("auth-submit").textContent = isRegister ? "Create account" : "Sign in";
    document.getElementById("auth-mode-toggle").textContent = isRegister ? "I already have an account" : "Create an account";
    document.getElementById("confirm-password-field").hidden = !isRegister;
    document.querySelector('#auth-form [name="password"]').autocomplete = isRegister ? "new-password" : "current-password";
    document.querySelector('#auth-form [name="password"]').minLength = isRegister ? 12 : 1;
}

function toggleAuthMode() {
    setAuthMode(authMode === "login" ? "register" : "login");
    setFeedback(document.getElementById("auth-feedback"), "");
}

async function handleAuthentication(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.elements.login_email.value.trim();
    const password = form.elements.password.value;
    const feedback = document.getElementById("auth-feedback");
    if (authMode === "register" && password !== form.elements.confirm_password.value) {
        setFeedback(feedback, "Passwords do not match.", "error");
        return;
    }
    const button = document.getElementById("auth-submit");
    button.disabled = true;
    try {
        const result = authMode === "register"
            ? await registerAccount(email, password)
            : await loginAccount(email, password);
        sessionStorage.setItem(SESSION_TOKEN_KEY, result.access_token);
        accountProfile = result.account;
        form.reset();
        setFeedback(feedback, "");
        renderAuthenticatedSettings();
        await loadAccountSettings();
    } catch (error) {
        setFeedback(feedback, error.message, "error");
    } finally {
        button.disabled = false;
    }
}

async function loadAccountSettings() {
    if (!sessionStorage.getItem(SESSION_TOKEN_KEY)) return showUnauthenticatedSettings();
    try {
        const result = await getAccount();
        accountProfile = result.account;
        renderAuthenticatedSettings();
        populateProfileForm(accountProfile);
        await loadSessions();
    } catch (error) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        accountProfile = null;
        showUnauthenticatedSettings();
        if (error.message !== "Sign in to manage your account.") console.error("Could not load account settings:", error);
    }
}

function showUnauthenticatedSettings() {
    document.getElementById("auth-panel").hidden = false;
    document.getElementById("settings-content").hidden = true;
}

function renderAuthenticatedSettings() {
    document.getElementById("auth-panel").hidden = true;
    document.getElementById("settings-content").hidden = false;
    updateProfileAvatars(accountProfile);
}

function populateProfileForm(account) {
    const form = document.getElementById("profile-form");
    ["name", "preferred_name", "email", "occupation", "organization", "time_zone", "date_format"].forEach((key) => {
        if (form.elements[key]) form.elements[key].value = account[key] || (key === "time_zone" ? "UTC" : "local");
    });
    const preferences = account.notification_preferences || {};
    form.elements.product_updates.checked = preferences.product_updates !== false;
    form.elements.security_alerts.checked = preferences.security_alerts !== false;
    document.querySelector('#account-form [name="login_email"]').value = account.login_email || "";
    updateProfileAvatars(account);
}

function updateProfileAvatars(account) {
    if (!account) return;
    const label = account.preferred_name || account.name || account.login_email || "InfoWeave";
    const initials = label.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("") || "IW";
    const picture = account.profile_picture || "";
    const avatar = document.getElementById("profile-shortcut");
    avatar.replaceChildren();
    if (picture) {
        const image = document.createElement("img");
        image.src = picture;
        image.alt = "";
        avatar.appendChild(image);
    } else avatar.textContent = initials;
    const preview = document.getElementById("profile-preview");
    preview.replaceChildren();
    if (picture) {
        const image = document.createElement("img");
        image.src = picture;
        image.alt = "Profile picture preview";
        preview.appendChild(image);
    } else preview.textContent = initials;
}

async function saveProfile(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    data.login_email = accountProfile.login_email;
    data.notification_preferences = {
        product_updates: form.elements.product_updates.checked,
        security_alerts: form.elements.security_alerts.checked
    };
    data.profile_picture = accountProfile.profile_picture || "";
    try {
        const result = await updateAccount(data);
        accountProfile = result.account;
        populateProfileForm(accountProfile);
        setFeedback(document.getElementById("profile-feedback"), "Personal settings saved.", "success");
    } catch (error) {
        setFeedback(document.getElementById("profile-feedback"), error.message, "error");
    }
}

async function saveLoginEmail(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = {
        login_email: form.elements.login_email.value.trim(),
        name: accountProfile.name,
        preferred_name: accountProfile.preferred_name,
        email: accountProfile.email,
        profile_picture: accountProfile.profile_picture,
        occupation: accountProfile.occupation,
        organization: accountProfile.organization,
        time_zone: accountProfile.time_zone,
        date_format: accountProfile.date_format,
        notification_preferences: accountProfile.notification_preferences
    };
    try {
        const result = await updateAccount(data);
        accountProfile = result.account;
        populateProfileForm(accountProfile);
        setFeedback(document.getElementById("account-feedback"), "Login email updated.", "success");
    } catch (error) {
        setFeedback(document.getElementById("account-feedback"), error.message, "error");
    }
}

async function handlePasswordChange(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
        await changeAccountPassword(form.elements.current_password.value, form.elements.new_password.value);
        form.reset();
        setFeedback(document.getElementById("account-feedback"), "Password changed. Other active sessions have been signed out.", "success");
        await loadSessions();
    } catch (error) {
        setFeedback(document.getElementById("account-feedback"), error.message, "error");
    }
}

async function handleLogout() {
    try {
        await logoutAccount();
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        accountProfile = null;
        showUnauthenticatedSettings();
        setAuthMode("login");
    } catch (error) {
        setFeedback(document.getElementById("account-feedback"), `Could not log out: ${error.message}`, "error");
    }
}

async function handleAccountDeletion(event) {
    event.preventDefault();
    if (!window.confirm("Permanently delete this account and revoke all its sessions? This cannot be undone.")) return;
    const form = event.currentTarget;
    try {
        await deleteAccount(form.elements.current_password.value, form.elements.confirmation.value);
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        accountProfile = null;
        form.reset();
        showUnauthenticatedSettings();
        setAuthMode("login");
        setFeedback(document.getElementById("auth-feedback"), "Account deleted. Your documents and vectors were not changed.", "success");
    } catch (error) {
        setFeedback(document.getElementById("account-feedback"), error.message, "error");
    }
}

async function loadSessions() {
    const container = document.getElementById("session-list");
    container.replaceChildren();
    try {
        const result = await getAccountSessions();
        (result.sessions || []).forEach((session) => {
            const row = document.createElement("div");
            row.className = "session-item";
            const info = document.createElement("div");
            const title = document.createElement("strong");
            title.textContent = `${session.current ? "This device" : "Signed-in session"}${session.user_agent ? ` · ${session.user_agent.slice(0, 70)}` : ""}`;
            const detail = document.createElement("small");
            detail.textContent = `Last active ${formatDate(session.last_seen_at)} · Expires ${formatDate(session.expires_at)}`;
            info.append(title, detail);
            row.appendChild(info);
            if (!session.current) {
                const revoke = document.createElement("button");
                revoke.className = "document-delete";
                revoke.type = "button";
                revoke.textContent = "Revoke";
                revoke.addEventListener("click", async () => {
                    try {
                        await revokeAccountSession(session.id);
                        await loadSessions();
                    } catch (error) {
                        setFeedback(document.getElementById("account-feedback"), error.message, "error");
                    }
                });
                row.appendChild(revoke);
            }
            container.appendChild(row);
        });
        if (!(result.sessions || []).length) container.appendChild(makeParagraph("No active sessions.", "empty-state"));
    } catch (error) {
        container.appendChild(makeParagraph(`Could not load sessions: ${error.message}`, "empty-state"));
    }
}

async function handleProfilePicture(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 2 * 1024 * 1024) {
        setFeedback(document.getElementById("profile-feedback"), "Choose a PNG, JPEG or WebP image up to 2 MB.", "error");
        return;
    }
    try {
        accountProfile.profile_picture = await readFileAsDataUrl(file);
        updateProfileAvatars(accountProfile);
        setFeedback(document.getElementById("profile-feedback"), "Picture selected. Save personal settings to keep it.", "");
    } catch (error) {
        setFeedback(document.getElementById("profile-feedback"), error.message, "error");
    }
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(String(reader.result)));
        reader.addEventListener("error", () => reject(new Error("Could not read the selected image.")));
        reader.readAsDataURL(file);
    });
}

function populateTimeZones() {
    const select = document.getElementById("time-zone-select");
    const selected = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const zones = typeof Intl.supportedValuesOf === "function"
        ? Intl.supportedValuesOf("timeZone")
        : ["UTC", selected];
    if (!zones.includes("UTC")) zones.unshift("UTC");
    if (!zones.includes(selected)) zones.unshift(selected);
    zones.forEach((zone) => {
        const option = document.createElement("option");
        option.value = zone;
        option.textContent = zone.replaceAll("_", " ");
        select.appendChild(option);
    });
}

function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Date unavailable";
    const format = accountProfile && accountProfile.date_format;
    const options = { timeZone: accountProfile && accountProfile.time_zone ? accountProfile.time_zone : undefined };
    if (format === "YMD") return new Intl.DateTimeFormat("en-CA", { ...options, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    if (format === "DMY") return new Intl.DateTimeFormat("en-GB", { ...options, day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
    if (format === "MDY") return new Intl.DateTimeFormat("en-US", { ...options, month: "2-digit", day: "2-digit", year: "numeric" }).format(date);
    return date.toLocaleDateString(undefined, { ...options, year: "numeric", month: "short", day: "numeric" });
}
