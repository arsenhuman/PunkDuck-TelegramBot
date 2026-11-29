// ownerNotify.js
//
// Sends operational alerts (startup, fatal crash, runtime errors) to the bot
// owner's private chat (BOT_OWNER_ID). The owner must have pressed /start in a
// DM with the bot once, otherwise Telegram rejects the message.
//
// Never throws: a failed alert is logged and swallowed, so alerting can't
// itself crash the bot.

const SETTINGS = require('../../settings');

const SEND_TIMEOUT_MS = 5000;
const MAX_TEXT_LENGTH = 3500; // Telegram limit is 4096; leave room for the header
const ERROR_ALERT_COOLDOWN_MS = 5 * 60 * 1000; // throttle non-fatal error alerts

let telegram = null;
let lastErrorAlertAt = 0;
let suppressedErrors = 0;

function initOwnerNotify(botTelegram) {
    telegram = botTelegram;
}

function formatError(err) {
    if (err instanceof Error) return err.stack || `${err.name}: ${err.message}`;
    try { return JSON.stringify(err); } catch { return String(err); }
}

async function notifyOwner(text) {
    if (!telegram || !SETTINGS.BOT_OWNER_ID) return;
    const body = text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}\n…(truncated)` : text;
    let timer;
    try {
        await Promise.race([
            telegram.sendMessage(SETTINGS.BOT_OWNER_ID, body, { disable_web_page_preview: true }),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('timeout')), SEND_TIMEOUT_MS);
            }),
        ]);
    } catch (err) {
        console.error('[ownerNotify] Failed to notify owner:', err.message);
    } finally {
        clearTimeout(timer);
    }
}

// Non-fatal errors (e.g. from bot.catch): at most one alert per cooldown window,
// the next alert reports how many were suppressed in between.
async function notifyOwnerError(context, err) {
    const now = Date.now();
    if (now - lastErrorAlertAt < ERROR_ALERT_COOLDOWN_MS) {
        suppressedErrors++;
        return;
    }
    lastErrorAlertAt = now;
    const suppressedNote = suppressedErrors > 0 ? `\n(+${suppressedErrors} more errors suppressed since last alert)` : '';
    suppressedErrors = 0;
    await notifyOwner(`⚠️ PunkDuck error: ${context}${suppressedNote}\n\n${formatError(err)}`);
}

module.exports = { initOwnerNotify, notifyOwner, notifyOwnerError, formatError };
