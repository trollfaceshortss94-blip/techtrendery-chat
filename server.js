const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = __dirname;
const MAX_BODY_BYTES = 64 * 1024;
const MIME_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".png": "image/png"
};

function loadLocalEnv() {
    const envPath = path.join(ROOT, ".env");
    if (!fs.existsSync(envPath)) return;

    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
        const entry = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!entry || entry[1] in process.env) continue;

        const value = entry[2].replace(/^(['"])(.*)\1$/, "$2");
        process.env[entry[1]] = value;
    }
}

function sendJson(response, statusCode, data) {
    response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(data));
}

function readJsonBody(request) {
    return new Promise((resolve, reject) => {
        let body = "";
        let rejected = false;
        request.setEncoding("utf8");

        request.on("data", (chunk) => {
            if (rejected) return;
            body += chunk;
            if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
                rejected = true;
                reject(Object.assign(new Error("Request body is too large."), { statusCode: 413 }));
            }
        });

        request.on("end", () => {
            if (rejected) return;
            try {
                resolve(JSON.parse(body));
            } catch {
                reject(Object.assign(new Error("Invalid JSON request."), { statusCode: 400 }));
            }
        });

        request.on("error", (error) => {
            if (!rejected) reject(error);
        });
    });
}

async function handleChat(request, response) {
    if (request.method !== "POST") {
        response.writeHead(405, { Allow: "POST" });
        response.end("Method not allowed");
        return;
    }

    loadLocalEnv();
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        sendJson(response, 503, { error: "Gemini is not configured. Add GEMINI_API_KEY to .env and try again." });
        return;
    }

    let payload;
    try {
        payload = await readJsonBody(request);
    } catch (error) {
        sendJson(response, error.statusCode || 400, { error: error.message });
        return;
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        sendJson(response, 400, { error: "Invalid chat request." });
        return;
    }

    const profileId = Number(payload.profileId);
    if (!Number.isInteger(profileId) || profileId < 1 || profileId > 8) {
        sendJson(response, 400, { error: "Invalid profile." });
        return;
    }

    if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
        sendJson(response, 400, { error: "Send a message to start chatting." });
        return;
    }

    const messages = payload.messages.slice(-20);
    const validMessages = messages.every((message) =>
        message &&
        (message.role === "user" || message.role === "model") &&
        typeof message.text === "string" &&
        message.text.trim().length > 0 &&
        message.text.length <= 4000
    );
    if (!validMessages || messages[messages.length - 1].role !== "user") {
        sendJson(response, 400, { error: "Invalid chat messages." });
        return;
    }

    let geminiResponse;
    try {
        geminiResponse = await fetch(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                },
                body: JSON.stringify({
                    systemInstruction: {
                        parts: [{
                            text: `You are a friendly, helpful AI chat companion for Profile ${profileId}. Reply naturally in the language the user writes in.`
                        }]
                    },
                    contents: messages.map((message) => ({
                        role: message.role,
                        parts: [{ text: message.text }]
                    }))
                })
            }
        );
    } catch (error) {
        console.error("Could not reach Gemini:", error.message);
        sendJson(response, 502, { error: "Could not connect to Gemini. Please try again." });
        return;
    }

    if (!geminiResponse.ok) {
        console.error(`Gemini returned HTTP ${geminiResponse.status}.`);
        sendJson(response, 502, { error: "Gemini could not reply. Check your API key and try again." });
        return;
    }

    let result;
    try {
        result = await geminiResponse.json();
    } catch {
        sendJson(response, 502, { error: "Gemini returned an unreadable response." });
        return;
    }

    const reply = result.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("")
        .trim();

    if (!reply) {
        sendJson(response, 502, { error: "Gemini did not return a reply. Please try a different message." });
        return;
    }

    sendJson(response, 200, { reply });
}

async function serveStatic(request, response) {
    if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD" });
        response.end("Method not allowed");
        return;
    }

    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
        response.writeHead(400);
        response.end("Invalid URL");
        return;
    }

    if (pathname === "/") pathname = "/index.html";
    const allowedFiles = new Set([
        "/index.html",
        "/chat.html",
        "/style.css",
        "/chat.css",
        "/chat.js"
    ]);
    if (!allowedFiles.has(pathname) && !pathname.startsWith("/images/")) {
        response.writeHead(404);
        response.end("Not found");
        return;
    }

    const filePath = path.resolve(ROOT, `.${pathname}`);
    if (!filePath.startsWith(`${ROOT}${path.sep}`)) {
        response.writeHead(403);
        response.end("Forbidden");
        return;
    }

    try {
        const file = await fs.promises.readFile(filePath);
        const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()];
        if (!contentType) {
            response.writeHead(404);
            response.end("Not found");
            return;
        }
        response.writeHead(200, { "Content-Type": contentType });
        response.end(request.method === "HEAD" ? undefined : file);
    } catch (error) {
        response.writeHead(error.code === "ENOENT" ? 404 : 500);
        response.end(error.code === "ENOENT" ? "Not found" : "Server error");
    }
}

loadLocalEnv();

const server = http.createServer((request, response) => {
    if (new URL(request.url, "http://localhost").pathname === "/api/chat") {
        handleChat(request, response).catch((error) => {
            console.error("Chat request failed:", error.message);
            sendJson(response, 500, { error: "The chat server encountered an error." });
        });
        return;
    }

    serveStatic(request, response).catch((error) => {
        console.error("Could not serve the requested file:", error.message);
        response.writeHead(500);
        response.end("Server error");
    });
});

const port = Number(process.env.PORT) || 4173;
server.listen(port, () => {
    console.log(`TechTrendery chat is running at http://localhost:${port}`);
});
