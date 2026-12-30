const API_BASE_URL = (
    window.INFOWEAVE_CONFIG?.apiBaseUrl || "http://127.0.0.1:8000"
).replace(/\/+$/, "");
const API_VERSION = `${API_BASE_URL}/api/v1`;
const API_ACCESS_KEY_STORAGE = "infoweave.api-access-key";

function getApiAccessKey() {
    try {
        return sessionStorage.getItem(API_ACCESS_KEY_STORAGE) || "";
    } catch {
        return "";
    }
}

function setApiAccessKey(key) {
    try {
        if (key && key.trim()) {
            sessionStorage.setItem(API_ACCESS_KEY_STORAGE, key.trim());
        } else {
            sessionStorage.removeItem(API_ACCESS_KEY_STORAGE);
        }
    } catch {
        // Ignore storage errors
    }
}

function buildHeaders(extraHeaders = {}, includeJson = false) {
    const headers = new Headers(extraHeaders || {});
    if (includeJson && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }
    if (!headers.has("Accept")) {
        headers.set("Accept", "application/json");
    }
    const apiKey = getApiAccessKey();
    if (apiKey) {
        headers.set("X-API-Key", apiKey);
    }
    return headers;
}

// --------------------------------------
// 1. Common API response handler
// --------------------------------------

async function handleAPIResponse(response) {
    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error(`The backend returned an invalid response (${response.status}).`);
    }

    if (!response.ok) {
        throw new Error(
            (data && data.detail) || `Request failed with status ${response.status}`
        );
    }

    return data;
}

// --------------------------------------
// 2. Check backend health (with Ollama/DB/Qdrant status)
// --------------------------------------

async function checkBackendHealth() {
    const statusText = document.getElementById("backend-status");
    const statusDots = document.querySelectorAll(".status-dot");
    const connectionLabel = document.getElementById("connection-label");

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(`${API_VERSION}/health`, {
            headers: buildHeaders(),
            signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const data = await handleAPIResponse(response);

        const healthy = data.backend === "healthy";
        const ollamaUp = Boolean(data.ollama && data.ollama.available);
        window.INFOWEAVE_HEALTH = data;

        if (statusText) {
            if (!healthy) {
                statusText.textContent = "Backend unavailable";
            } else if (!ollamaUp) {
                statusText.textContent = "Backend connected · Ollama offline";
            } else {
                statusText.textContent = `Backend connected · ${data.ollama.model || "AI ready"}`;
            }
        }

        statusDots.forEach((dot) => {
            dot.style.backgroundColor = healthy
                ? ollamaUp
                    ? "#63d8ad"
                    : "#d3a13f"
                : "#ff8491";
        });
        if (connectionLabel) {
            connectionLabel.textContent = healthy ? "Backend connected" : "Backend unavailable";
        }

        document.dispatchEvent(new CustomEvent("infoweave:health", { detail: data }));
        return data;
    } catch (error) {
        window.INFOWEAVE_HEALTH = null;
        if (statusText) {
            statusText.textContent = "Backend offline (start local PC & tunnel)";
        }

        statusDots.forEach((dot) => {
            dot.style.backgroundColor = "#ff8491";
        });
        if (connectionLabel) connectionLabel.textContent = "Backend offline";

        document.dispatchEvent(new CustomEvent("infoweave:health", { detail: null }));
        console.error("Backend connection error:", error);
        throw error;
    }
}

// --------------------------------------
// 3. Upload document and extract text
// --------------------------------------

async function uploadDocument(file) {
    const formData = new FormData();
    formData.append("file", file);

    const response = await fetch(`${API_VERSION}/documents/upload`, {
        method: "POST",
        headers: buildHeaders(),
        body: formData,
    });

    return await handleAPIResponse(response);
}

// --------------------------------------
// 4. Upload and index document in Qdrant
// --------------------------------------

async function indexDocument(file, onProgress = () => {}) {
    const formData = new FormData();
    formData.append("file", file);

    return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", `${API_VERSION}/knowledge/index`);
        const apiKey = getApiAccessKey();
        if (apiKey) request.setRequestHeader("X-API-Key", apiKey);

        request.upload.addEventListener("progress", (event) => {
            if (event.lengthComputable) {
                onProgress(Math.round((event.loaded / event.total) * 100));
            }
        });
        request.addEventListener("load", () => {
            let data;
            try {
                data = JSON.parse(request.responseText);
            } catch {
                reject(new Error(`The backend returned an invalid response (${request.status}).`));
                return;
            }

            if (request.status < 200 || request.status >= 300) {
                reject(new Error(data.detail || `Request failed with status ${request.status}`));
                return;
            }

            resolve(data);
        });
        request.addEventListener("error", () => {
            reject(new Error("Could not reach the backend while uploading the document."));
        });
        request.addEventListener("abort", () => {
            reject(new Error("The document upload was cancelled."));
        });
        request.send(formData);
    });
}

// --------------------------------------
// 5. Document history, summaries and deletion
// --------------------------------------

async function listDocuments(search = "") {
    const url = new URL(`${API_VERSION}/documents`);
    if (search.trim()) {
        url.searchParams.set("search", search.trim());
    }
    const response = await fetch(url, { headers: buildHeaders() });
    return await handleAPIResponse(response);
}

async function analyzeDocumentText(text) {
    const response = await fetch(`${API_VERSION}/documents/analyze`, {
        method: "POST",
        headers: buildHeaders({}, true),
        body: JSON.stringify({ text }),
    });

    const analysis = await handleAPIResponse(response);
    const hasPeopleOrOrganizations = (analysis.entities || []).some((entity) =>
        ["PERSON", "PER", "ORG"].includes(entity.label)
    );

    if (!hasPeopleOrOrganizations) {
        try {
            const entityResponse = await fetch(`${API_VERSION}/documents/analyze/huggingface`, {
                method: "POST",
                headers: buildHeaders({}, true),
                body: JSON.stringify({ text }),
            });
            const entityAnalysis = await handleAPIResponse(entityResponse);
            const entities = (entityAnalysis.entities || []).map((entity) => ({
                ...entity,
                label: entity.label === "PER" ? "PERSON" : entity.label,
            }));
            analysis.entities = [...(analysis.entities || []), ...entities];
        } catch (error) {
            analysis.huggingface_error = error.message;
            console.error("Hugging Face entity fallback failed:", error);
        }
    }

    return analysis;
}

async function deleteDocument(documentId) {
    const response = await fetch(
        `${API_VERSION}/documents/${encodeURIComponent(documentId)}`,
        { method: "DELETE", headers: buildHeaders() }
    );

    return await handleAPIResponse(response);
}

async function getDocumentSummary(documentId) {
    const response = await fetch(
        `${API_VERSION}/documents/${encodeURIComponent(documentId)}/summary`,
        { headers: buildHeaders() }
    );
    return await handleAPIResponse(response);
}

async function regenerateDocumentSummary(documentId) {
    const response = await fetch(
        `${API_VERSION}/documents/${encodeURIComponent(documentId)}/summary/regenerate`,
        { method: "POST", headers: buildHeaders() }
    );
    return await handleAPIResponse(response);
}

// --------------------------------------
// 6. Check Qdrant database status
// --------------------------------------

async function getKnowledgeStatus() {
    const response = await fetch(`${API_VERSION}/knowledge/status`, {
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

// --------------------------------------
// 7. Ask questions using RAG & Conversations
// --------------------------------------

async function askAIQuestion(question, topK = 5, documentIds = null, conversationId = null) {
    if (!question || !question.trim()) {
        throw new Error("Please enter a question.");
    }

    const body = { question: question.trim(), top_k: topK };
    if (Array.isArray(documentIds) && documentIds.length) {
        body.document_ids = documentIds;
    }
    if (conversationId) {
        body.conversation_id = conversationId;
    }

    const response = await fetch(`${API_VERSION}/rag/ask`, {
        method: "POST",
        headers: buildHeaders({}, true),
        body: JSON.stringify(body),
    });

    return await handleAPIResponse(response);
}

async function listConversations() {
    const response = await fetch(`${API_VERSION}/conversations`, {
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

async function createConversation(title = "New conversation", documentIds = []) {
    const response = await fetch(`${API_VERSION}/conversations`, {
        method: "POST",
        headers: buildHeaders({}, true),
        body: JSON.stringify({ title, document_ids: documentIds }),
    });
    return await handleAPIResponse(response);
}

async function getConversation(conversationId) {
    const response = await fetch(
        `${API_VERSION}/conversations/${encodeURIComponent(conversationId)}`,
        { headers: buildHeaders() }
    );
    return await handleAPIResponse(response);
}

async function deleteConversation(conversationId) {
    const response = await fetch(
        `${API_VERSION}/conversations/${encodeURIComponent(conversationId)}`,
        { method: "DELETE", headers: buildHeaders() }
    );
    return await handleAPIResponse(response);
}

async function sendConversationMessage(conversationId, question, topK = 5, documentIds = null) {
    const body = { question: question.trim(), top_k: topK };
    if (documentIds !== null) {
        body.document_ids = documentIds;
    }
    const response = await fetch(
        `${API_VERSION}/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
            method: "POST",
            headers: buildHeaders({}, true),
            body: JSON.stringify(body),
        }
    );
    return await handleAPIResponse(response);
}

// --------------------------------------
// 8. Smart Tasks & Deadlines
// --------------------------------------

async function listTasks(params = {}) {
    const url = new URL(`${API_VERSION}/tasks`);
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && String(value).trim() !== "") {
            url.searchParams.set(key, String(value).trim());
        }
    });
    const response = await fetch(url, { headers: buildHeaders() });
    return await handleAPIResponse(response);
}

async function getUpcomingTasks(days = 14) {
    const response = await fetch(`${API_VERSION}/tasks/upcoming?days=${encodeURIComponent(days)}`, {
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

async function createTask(payload) {
    const response = await fetch(`${API_VERSION}/tasks`, {
        method: "POST",
        headers: buildHeaders({}, true),
        body: JSON.stringify(payload),
    });
    return await handleAPIResponse(response);
}

async function updateTask(taskId, payload) {
    const response = await fetch(`${API_VERSION}/tasks/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        headers: buildHeaders({}, true),
        body: JSON.stringify(payload),
    });
    return await handleAPIResponse(response);
}

async function deleteTask(taskId) {
    const response = await fetch(`${API_VERSION}/tasks/${encodeURIComponent(taskId)}`, {
        method: "DELETE",
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

async function extractAllTasks() {
    const response = await fetch(`${API_VERSION}/tasks/extract`, {
        method: "POST",
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

// --------------------------------------
// 9. Knowledge Graph
// --------------------------------------

async function getKnowledgeGraph(entityType = "", search = "") {
    const url = new URL(`${API_VERSION}/graph`);
    if (entityType) url.searchParams.set("entity_type", entityType);
    if (search.trim()) url.searchParams.set("search", search.trim());
    const response = await fetch(url, { headers: buildHeaders() });
    return await handleAPIResponse(response);
}

async function getEntityDetail(entityId) {
    const response = await fetch(
        `${API_VERSION}/graph/entities/${encodeURIComponent(entityId)}`,
        { headers: buildHeaders() }
    );
    return await handleAPIResponse(response);
}

async function rebuildKnowledgeGraph() {
    const response = await fetch(`${API_VERSION}/graph/rebuild`, {
        method: "POST",
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

// --------------------------------------
// 10. Dashboard Analytics & Activity
// --------------------------------------

async function getDashboardStats(days = 0) {
    const url = new URL(`${API_VERSION}/dashboard/stats`);
    if (days > 0) url.searchParams.set("days", String(days));
    const response = await fetch(url, { headers: buildHeaders() });
    return await handleAPIResponse(response);
}

// --------------------------------------
// 11. Intelligence & Account
// --------------------------------------

async function getIntelligence() {
    const response = await fetch(`${API_VERSION}/intelligence`, {
        headers: buildHeaders(),
    });
    return await handleAPIResponse(response);
}

async function saveIntelligence(documentId, analysis) {
    const response = await fetch(`${API_VERSION}/intelligence`, {
        method: "PUT",
        headers: buildHeaders({}, true),
        body: JSON.stringify({ document_id: documentId, analysis }),
    });
    return await handleAPIResponse(response);
}

async function accountRequest(path, options = {}) {
    const token = window.sessionStorage.getItem("infoweave.session-token");
    const headers = buildHeaders(options.headers || {}, Boolean(options.body && !(options.body instanceof FormData)));
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(`${API_VERSION}${path}`, {
        ...options,
        headers,
    });
    return await handleAPIResponse(response);
}

async function registerAccount(loginEmail, password) {
    return accountRequest("/auth/register", {
        method: "POST",
        body: JSON.stringify({ login_email: loginEmail, password }),
    });
}

async function loginAccount(loginEmail, password) {
    return accountRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify({ login_email: loginEmail, password }),
    });
}

async function getAccount() {
    return accountRequest("/account");
}

async function updateAccount(account) {
    return accountRequest("/account", {
        method: "PATCH",
        body: JSON.stringify(account),
    });
}

async function changeAccountPassword(currentPassword, newPassword) {
    return accountRequest("/account/password", {
        method: "POST",
        body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
        }),
    });
}

async function getAccountSessions() {
    return accountRequest("/account/sessions");
}

async function revokeAccountSession(sessionId) {
    return accountRequest(`/account/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
    });
}

async function logoutAccount() {
    return accountRequest("/auth/logout", { method: "POST" });
}

async function deleteAccount(currentPassword, confirmation) {
    return accountRequest("/account", {
        method: "DELETE",
        body: JSON.stringify({
            current_password: currentPassword,
            confirmation,
        }),
    });
}
