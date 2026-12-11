const profileNumber = Number(new URLSearchParams(window.location.search).get("profile"));
const profileId = Number.isInteger(profileNumber) && profileNumber >= 1 && profileNumber <= 8
    ? profileNumber
    : 1;

const profileImage = document.querySelector("#profile-image");
const profileName = document.querySelector("#profile-name");
const messagesElement = document.querySelector("#chat-messages");
const chatForm = document.querySelector("#chat-form");
const messageInput = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const chatStatus = document.querySelector("#chat-status");
const conversation = [];

profileName.textContent = `Profile ${profileId}`;
profileImage.src = `images/${profileId}.jpg`;
profileImage.alt = `Profile ${profileId}`;

function addMessage(text, role) {
    const message = document.createElement("p");
    message.className = `message ${role === "user" ? "user-message" : "assistant-message"}`;
    message.textContent = text;
    messagesElement.append(message);
    messagesElement.scrollTop = messagesElement.scrollHeight;
}

chatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = messageInput.value.trim();
    if (!text || sendButton.disabled) return;

    conversation.push({ role: "user", text });
    addMessage(text, "user");
    messageInput.value = "";
    chatStatus.textContent = "";
    sendButton.disabled = true;

    try {
        const response = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                profileId,
                messages: conversation.slice(-20)
            })
        });
        const responseBody = await response.text();
        let result;
        try {
            result = responseBody ? JSON.parse(responseBody) : null;
        } catch {
            result = null;
        }

        if (!result || typeof result !== "object") {
            const message = response.status === 405
                ? 'This page is on a static server. Run "node server.js" in the project folder, then open http://localhost:4173.'
                : `Chat server returned an invalid response (HTTP ${response.status}). Run "node server.js" in the project folder.`;
            throw new Error(message);
        }
        if (!response.ok) {
            throw new Error(result.error || "The chat request failed.");
        }

        if (typeof result.reply !== "string" || !result.reply.trim()) {
            throw new Error("The chat server returned an empty reply. Please try again.");
        }

        conversation.push({ role: "model", text: result.reply });
        addMessage(result.reply, "assistant");
    } catch (error) {
        conversation.pop();
        chatStatus.textContent = error.message || "Could not connect to the chat server.";
    } finally {
        sendButton.disabled = false;
        messageInput.focus();
    }
});
