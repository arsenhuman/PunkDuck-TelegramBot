require('dotenv').config();

const SETTINGS = require('../settings');

const { Telegraf } = require('telegraf');
const { registerHandlers } = require('./handlers');
const { closePool } = require('./core/db');
const { startAutoSummaryScheduler } = require('./features/autoSummaryScheduler');
const { initOwnerNotify, notifyOwner, notifyOwnerError, formatError } = require('./core/ownerNotify');

const BOT_TOKEN = SETTINGS.BOT_TOKEN;
if (!BOT_TOKEN) {
    console.error('[index] Environment variable BOT_TOKEN is not set. Stopping.');
    process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
initOwnerNotify(bot.telegram);

registerHandlers(bot);

bot.catch((err, ctx) => {
    const chatId = ctx.chat?.id ?? 'n/a';
    console.error(`[index] Unhandled error for update ${ctx.updateType} (chat ${chatId}):`, err);
    notifyOwnerError(`unhandled ${ctx.updateType} update in chat ${chatId}`, err);
});

// Last-resort handlers: log, try to alert the owner, then exit with a non-zero
// code so Docker restarts the container and the restart is visible.
let fatalInProgress = false;
async function fatal(kind, err) {
    if (fatalInProgress) return;
    fatalInProgress = true;
    console.error(`[index] FATAL ${kind}:`, err);
    await notifyOwner(`🔥 PunkDuck crashed (${kind}), container will restart.\n\n${formatError(err)}`);
    process.exit(1);
}

process.on('unhandledRejection', (reason) => fatal('unhandledRejection', reason));
process.on('uncaughtException', (err) => fatal('uncaughtException', err));

async function start() {
    // In Telegraf 4.16 launch() resolves only when polling stops, so
    // post-start work has to go in the onLaunch callback.
    await bot.launch(() => {
        startAutoSummaryScheduler(bot);
        console.log(`[index] Bot @${bot.botInfo?.username} started (long polling).`);
        notifyOwner(`✅ PunkDuck started at ${new Date().toISOString()}. If you didn't deploy just now, it probably crashed and restarted.`);
    });
}

async function shutdown(signal) {
    console.log(`[index] Received ${signal}, stopping...`);
    bot.stop(signal);
    await closePool();
    process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

start().catch((err) => fatal('startup failure', err));
