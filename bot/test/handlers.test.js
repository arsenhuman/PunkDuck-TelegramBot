const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { src, loadWithStubs, fakeCtx, fakeTenant, fakeBot } = require('./helpers');
const SETTINGS = require('../settings');

const HOUR = 3_600_000;

/**
 * Loads handlers.js with every collaborator stubbed (i18n, help and
 * editionPresets stay real). `overrides` tweaks individual stubs.
 * Returns { handlers, calls, names }.
 */
function loadHandlers(overrides = {}) {
    const calls = [];
    const record = (name, impl = async () => {}) => (...args) => {
        calls.push({ name, args });
        return impl(...args);
    };
    const tenant = overrides.tenant ?? fakeTenant({ features: overrides.features });

    const stubs = {
        db: {
            upsertChat: record('upsertChat'),
            saveMessage: record('saveMessage'),
            getMessagesSince: record('getMessagesSince', async () => [{ id: 1 }, { id: 2 }]),
            saveSummary: record('saveSummary'),
            getLastSummaryTime: record('getLastSummaryTime', async () => null),
            ...overrides.db,
        },
        featureGate: {
            checkUsageLimit: async () => overrides.usage ?? { allowed: true, limit: null },
        },
        resolveTenant: {
            resolveTenant: record('resolveTenant', async () => tenant),
            invalidateTenantCache: record('invalidateTenantCache'),
        },
        tenantSettings: {
            setAutoSummaryThread: record('setAutoSummaryThread'),
            updateTenantSettings: record('updateTenantSettings'),
        },
        summary: {
            generateSummary: record('generateSummary', async (rows) => ({
                summaryText: 'digest', modelUsed: 'gpt-test', messagesUsed: rows.length,
            })),
        },
        bully: {
            shouldRandomBully: () => overrides.randomBully ?? false,
            randomBully: record('randomBully'),
            handleReply: record('handleReply'),
        },
        cigarette: {
            requestCigarette: record('requestCigarette'),
            registerCigaretteHandlers: record('registerCigaretteHandlers'),
        },
        beer: {
            requestBeer: record('requestBeer'),
            registerBeerHandlers: record('registerBeerHandlers'),
        },
        faq: {
            mentionsBot: (ctx) => /@punkduck_bot/i.test(ctx.message?.text ?? ''),
            handleFaqQuestion: record('handleFaqQuestion', overrides.faqQuestion),
            handleSetFaq: record('handleSetFaq'),
        },
        menu: {
            handleSettingsCommand: record('handleSettingsCommand'),
            registerSettingsHandlers: record('registerSettingsHandlers'),
        },
        adminCheck: { isChatAdmin: async () => overrides.isAdmin ?? true },
        registry: {
            COMMAND_FEATURES: [
                { command: 'joke', feature: 'jokes', handler: record('jokeHandler', overrides.jokeHandler) },
                { command: 'roast', feature: 'bully', handler: record('roastHandler') },
            ],
        },
    };

    const handlers = loadWithStubs(src('handlers.js'), {
        [src('core/db.js')]: stubs.db,
        [src('core/featureGate.js')]: stubs.featureGate,
        [src('core/resolveTenant.js')]: stubs.resolveTenant,
        [src('core/tenantSettings.js')]: stubs.tenantSettings,
        [src('features/summary.js')]: stubs.summary,
        [src('features/bully.js')]: stubs.bully,
        [src('features/cigarette.js')]: stubs.cigarette,
        [src('features/beer.js')]: stubs.beer,
        [src('features/faq.js')]: stubs.faq,
        [src('features/menu.js')]: stubs.menu,
        [src('utils/adminCheck.js')]: stubs.adminCheck,
        [src('commandFeatureRegistry.js')]: stubs.registry,
    });

    return { handlers, calls, tenant, names: () => calls.map((c) => c.name) };
}

function setup(overrides) {
    const loaded = loadHandlers(overrides);
    const bot = fakeBot();
    loaded.handlers.registerHandlers(bot);
    return { ...loaded, bot };
}

const next = async () => {};

describe('parsePeriodArg', () => {
    const { parsePeriodArg } = loadHandlers().handlers;

    test('parses minutes, hours and days', () => {
        assert.equal(parsePeriodArg('30m'), 30 * 60_000);
        assert.equal(parsePeriodArg('6h'), 6 * HOUR);
        assert.equal(parsePeriodArg('3d'), 3 * 24 * HOUR);
    });

    test('is case-insensitive and trims whitespace', () => {
        assert.equal(parsePeriodArg(' 6H '), 6 * HOUR);
    });

    test('returns null for unrecognised input', () => {
        for (const bad of ['abc', '6x', '-6h', 'h6', '', '6.5h']) {
            assert.equal(parsePeriodArg(bad), null, `input ${JSON.stringify(bad)}`);
        }
    });

    test('a bare number is treated as hours', { todo: 'BUG: "6" currently yields NaN' }, () => {
        assert.equal(parsePeriodArg('6'), 6 * HOUR);
    });
});

describe('resolvePeriodStart', () => {
    test('explicit window does not move the checkpoint', async () => {
        const { handlers, names } = loadHandlers();
        const before = Date.now();
        const { periodStart, isCheckpoint } = await handlers.resolvePeriodStart(-1, '6h');
        assert.equal(isCheckpoint, false);
        assert.ok(Math.abs(periodStart.getTime() - (before - 6 * HOUR)) < 1000);
        assert.ok(!names().includes('getLastSummaryTime'), 'should not query the checkpoint');
    });

    test('no argument continues from the last checkpoint', async () => {
        const last = new Date('2026-07-01T12:00:00Z');
        const { handlers } = loadHandlers({ db: { getLastSummaryTime: async () => last } });
        const result = await handlers.resolvePeriodStart(-1, undefined);
        assert.deepEqual(result, { periodStart: last, isCheckpoint: true });
    });

    test('no argument and no previous checkpoint falls back to the last 24h', async () => {
        const { handlers } = loadHandlers();
        const before = Date.now();
        const { periodStart, isCheckpoint } = await handlers.resolvePeriodStart(-1, undefined);
        assert.equal(isCheckpoint, true);
        assert.ok(Math.abs(periodStart.getTime() - (before - 24 * HOUR)) < 1000);
    });

    test('"/summary 6" is a one-off window and must not move the checkpoint', { todo: 'BUG: falls through to a checkpoint summary' }, async () => {
        const { handlers } = loadHandlers();
        const { isCheckpoint } = await handlers.resolvePeriodStart(-1, '6');
        assert.equal(isCheckpoint, false);
    });
});

describe('extractContent', () => {
    const { extractContent } = loadHandlers().handlers;

    test('classifies message types and picks the right text', () => {
        const cases = [
            [{ text: 'hi' }, { messageType: 'text', textContent: 'hi' }],
            [{ photo: [{}], caption: 'pic' }, { messageType: 'photo', textContent: 'pic' }],
            [{ photo: [{}] }, { messageType: 'photo', textContent: null }],
            [{ video: {} }, { messageType: 'video', textContent: null }],
            [{ voice: {} }, { messageType: 'voice', textContent: null }],
            [{ audio: {}, caption: 'song' }, { messageType: 'audio', textContent: 'song' }],
            [{ document: { file_name: 'plan.pdf' } }, { messageType: 'document', textContent: 'plan.pdf' }],
            [{ document: { file_name: 'plan.pdf' }, caption: 'see' }, { messageType: 'document', textContent: 'see' }],
            [{ sticker: { emoji: '🦆' } }, { messageType: 'sticker', textContent: '🦆' }],
            [{ poll: { question: 'when?' } }, { messageType: 'poll', textContent: 'when?' }],
            [{ location: {} }, { messageType: 'location', textContent: null }],
            [{ video_note: {} }, { messageType: 'video_note', textContent: null }],
            [{ dice: {} }, { messageType: 'other', textContent: null }],
        ];
        for (const [msg, expected] of cases) {
            assert.deepEqual(extractContent(msg), expected, JSON.stringify(msg));
        }
    });
});

describe('formatPeriodLabel', () => {
    const { formatPeriodLabel } = loadHandlers().handlers;

    test('renders "from <start> to <end>"', () => {
        const label = formatPeriodLabel(new Date('2026-07-01T10:00:00Z'), new Date('2026-07-02T10:00:00Z'));
        assert.match(label, /^from \d{2}\.\d{2}, \d{2}:\d{2} to \d{2}\.\d{2}, \d{2}:\d{2}$/);
    });

    test.todo('is localized for the tenant language (currently hardcoded English inside the Russian summaryResult)');
});

describe('message pipeline (registerHandlers)', () => {
    test('registers built-in commands, registry commands and button handlers', () => {
        const { bot, names } = setup();
        assert.deepEqual(
            Object.keys(bot.commands).sort(),
            ['edition', 'help', 'joke', 'roast', 'setfaq', 'setsummarythread', 'settings', 'start', 'summary'],
        );
        for (const n of ['registerCigaretteHandlers', 'registerBeerHandlers', 'registerSettingsHandlers']) {
            assert.ok(names().includes(n), n);
        }
    });

    test('plain messages are logged to the database', async () => {
        const { bot, calls } = setup();
        await bot.onHandlers.message(fakeCtx({ text: 'hello' }), next);
        const saved = calls.find((c) => c.name === 'saveMessage').args[0];
        assert.equal(saved.textContent, 'hello');
        assert.equal(saved.messageType, 'text');
        assert.equal(saved.chatId, -100);
        assert.ok(saved.sentAt instanceof Date);
    });

    test('the chat is upserted before the tenant is resolved (chat_settings FK)', async () => {
        const { bot, names } = setup();
        await bot.onHandlers.message(fakeCtx({ text: 'hello' }), next);
        assert.ok(names().indexOf('upsertChat') < names().indexOf('resolveTenant'));
    });

    test('commands are not logged as chat messages', async () => {
        const { bot, names } = setup();
        await bot.onHandlers.message(fakeCtx({ text: '/summary' }), next);
        assert.ok(!names().includes('saveMessage'));
    });

    test('a failing DB write does not stop the pipeline', async (t) => {
        t.mock.method(console, 'error', () => {});
        const { bot } = setup({ db: { upsertChat: async () => { throw new Error('db down'); } } });
        let nextCalled = false;
        await bot.onHandlers.message(fakeCtx({ text: 'hello' }), async () => { nextCalled = true; });
        assert.ok(nextCalled);
    });

    test('an @-mention goes to the FAQ when faq is enabled, and nothing else fires', async (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { bot, names } = setup({ features: { faq: { enabled: true } }, randomBully: true });
        await bot.onHandlers.message(fakeCtx({ text: '@punkduck_bot when do gates open?' }), next);
        assert.ok(names().includes('handleFaqQuestion'));
        assert.ok(!names().includes('randomBully'));
        assert.ok(!names().includes('requestCigarette'));
    });

    test('an @-mention is not treated as an FAQ question when faq is disabled', async () => {
        const { bot, names } = setup({ features: { faq: { enabled: false } } });
        await bot.onHandlers.message(fakeCtx({ text: '@punkduck_bot hi' }), next);
        assert.ok(!names().includes('handleFaqQuestion'));
    });

    test('an FAQ failure is reported to the chat', async (t) => {
        t.mock.method(console, 'error', () => {});
        const { bot } = setup({
            features: { faq: { enabled: true } },
            faqQuestion: async () => { throw new Error('openai down'); },
        });
        const ctx = fakeCtx({ text: '@punkduck_bot hi' });
        await bot.onHandlers.message(ctx, next);
        assert.equal(ctx.replies.length, 1);
        assert.doesNotMatch(ctx.replies[0].body, /missing/);
    });

    test('a reply to the bot goes to handleReply when bully is enabled', async () => {
        const { bot, names } = setup();
        await bot.onHandlers.message(fakeCtx({ text: 'shut up', replyTo: { from: { id: 999 } } }), next);
        assert.ok(names().includes('handleReply'));
        assert.ok(!names().includes('randomBully'));
    });

    test('a reply to the bot is ignored when bully is disabled', async () => {
        const { bot, names } = setup({ features: { bully: { enabled: false } } });
        await bot.onHandlers.message(fakeCtx({ text: 'shut up', replyTo: { from: { id: 999 } } }), next);
        assert.ok(!names().includes('handleReply'));
    });

    test('random bully excludes cigarette and beer on the same message', async (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { bot, names } = setup({
            randomBully: true,
            features: { cigarette: { enabled: true, chance: 1 }, beer: { enabled: true, chance: 1 } },
        });
        await bot.onHandlers.message(fakeCtx({ text: 'hi' }), next);
        assert.ok(names().includes('randomBully'));
        assert.ok(!names().includes('requestCigarette'));
        assert.ok(!names().includes('requestBeer'));
    });

    test('cigarette fires according to the tenant chance', async (t) => {
        t.mock.method(Math, 'random', () => 0.001);
        const { bot, names } = setup({ features: { cigarette: { enabled: true, chance: 0.01 }, beer: { enabled: false } } });
        await bot.onHandlers.message(fakeCtx({ text: 'hi' }), next);
        assert.ok(names().includes('requestCigarette'));
    });

    test('cigarette does not fire when disabled', async (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { bot, names } = setup({ features: { cigarette: { enabled: false, chance: 1 } } });
        await bot.onHandlers.message(fakeCtx({ text: 'hi' }), next);
        assert.ok(!names().includes('requestCigarette'));
    });

    test('beer fires according to the tenant chance, independently of cigarette', async (t) => {
        t.mock.method(Math, 'random', () => 0.001);
        const { bot, names } = setup({ features: { cigarette: { enabled: false }, beer: { enabled: true, chance: 0.01 } } });
        await bot.onHandlers.message(fakeCtx({ text: 'hi' }), next);
        assert.ok(names().includes('requestBeer'));
        assert.ok(!names().includes('requestCigarette'));
    });

    test('registry commands do nothing when their feature is disabled', async () => {
        const { bot, names } = setup({ features: { jokes: { enabled: false } } });
        const ctx = fakeCtx({ text: '/joke' });
        await bot.commands.joke(ctx);
        assert.equal(ctx.replies.length, 0);
        assert.ok(!names().includes('jokeHandler'));
    });

    test('registry commands receive (ctx, tenant)', async () => {
        const { bot, calls, tenant } = setup();
        const ctx = fakeCtx({ text: '/joke' });
        await bot.commands.joke(ctx);
        const call = calls.find((c) => c.name === 'jokeHandler');
        assert.equal(call.args[0], ctx);
        assert.equal(call.args[1], tenant);
    });

    test('a failing registry command replies with a generic error', async (t) => {
        t.mock.method(console, 'error', () => {});
        const { bot } = setup({ jokeHandler: async () => { throw new Error('boom'); } });
        const ctx = fakeCtx({ text: '/joke' });
        await bot.commands.joke(ctx);
        assert.equal(ctx.replies.length, 1);
        assert.doesNotMatch(ctx.replies[0].body, /missing/);
    });

    test('a first command in a brand-new chat registers the chat before tenant lookup', { todo: 'BUG: commands skip upsertChat, so the chat_settings FK insert fails' }, async () => {
        const { bot, names } = setup();
        await bot.commands.joke(fakeCtx({ text: '/joke' }));
        assert.ok(names().includes('upsertChat'));
    });
});

describe('/summary command', () => {
    test('happy path: generates, saves as checkpoint, replies with Markdown', async () => {
        const { bot, calls, tenant } = setup();
        const ctx = fakeCtx({ text: '/summary' });
        await bot.commands.summary(ctx);

        assert.equal(calls.find((c) => c.name === 'generateSummary').args[1], tenant);

        const saved = calls.find((c) => c.name === 'saveSummary').args[0];
        assert.equal(saved.isCheckpoint, true);
        assert.equal(saved.summaryText, 'digest');
        assert.equal(saved.messageCount, 2);
        assert.equal(saved.requestedBy, 1);

        assert.equal(ctx.replies.length, 2, 'progress message + result');
        const result = ctx.replies[1];
        assert.match(result.body, /digest/);
        assert.match(result.body, /\(2 сообщ\.\)/);
        assert.equal(result.opts.parse_mode, 'Markdown');
        assert.equal(result.opts.reply_to_message_id, 10);
    });

    test('explicit window is saved as a non-checkpoint summary', async () => {
        const { bot, calls } = setup();
        await bot.commands.summary(fakeCtx({ text: '/summary 6h' }));
        assert.equal(calls.find((c) => c.name === 'saveSummary').args[0].isCheckpoint, false);
    });

    test('does nothing when the summary feature is disabled', async () => {
        const { bot, names } = setup({ features: { summary: { enabled: false } } });
        const ctx = fakeCtx({ text: '/summary' });
        await bot.commands.summary(ctx);
        assert.equal(ctx.replies.length, 0);
        assert.ok(!names().includes('generateSummary'));
    });

    test('refuses when the usage limit is exhausted', async () => {
        const { bot, names } = setup({ usage: { allowed: false, limit: 5 } });
        const ctx = fakeCtx({ text: '/summary' });
        await bot.commands.summary(ctx);
        assert.equal(ctx.replies.length, 1);
        assert.match(ctx.replies[0].body, /лимит/);
        assert.ok(!names().includes('generateSummary'));
    });

    test('reports an error when generation fails, without saving', async (t) => {
        t.mock.method(console, 'error', () => {});
        const { bot, names } = setup({ db: { getMessagesSince: async () => { throw new Error('boom'); } } });
        const ctx = fakeCtx({ text: '/summary' });
        await bot.commands.summary(ctx);
        assert.match(ctx.replies.at(-1).body, /сломалось/);
        assert.ok(!names().includes('saveSummary'));
    });

    test('checkpoint is not advanced if Telegram rejects the result message', { todo: 'BUG: saveSummary runs before the reply, so a Markdown/length error loses the period' }, async (t) => {
        t.mock.method(console, 'error', () => {});
        const { bot, names } = setup();
        const ctx = fakeCtx({ text: '/summary' });
        const originalReply = ctx.reply;
        ctx.reply = async (body, opts) => {
            if (opts?.parse_mode) throw new Error("400: Bad Request: can't parse entities");
            return originalReply(body, opts);
        };
        await bot.commands.summary(ctx);
        assert.ok(!names().includes('saveSummary'));
    });
});

describe('admin commands', () => {
    test('/settings is refused for non-admins', async () => {
        const { bot, names } = setup({ isAdmin: false });
        const ctx = fakeCtx({ text: '/settings' });
        await bot.commands.settings(ctx);
        assert.equal(ctx.replies.length, 1);
        assert.ok(!names().includes('handleSettingsCommand'));
    });

    test('/settings opens the menu for admins', async () => {
        const { bot, names } = setup();
        await bot.commands.settings(fakeCtx({ text: '/settings' }));
        assert.ok(names().includes('handleSettingsCommand'));
    });

    test('/setsummarythread stores the current topic and invalidates the cache', async () => {
        const { bot, calls, names } = setup();
        const ctx = fakeCtx({ text: '/setsummarythread', extra: { message_thread_id: 77 } });
        await bot.commands.setsummarythread(ctx);
        assert.deepEqual(calls.find((c) => c.name === 'setAutoSummaryThread').args, [-100, 77]);
        assert.ok(names().includes('invalidateTenantCache'));
        assert.equal(ctx.replies[0].opts.message_thread_id, 77);
    });

    test('/setsummarythread is refused when auto-summary is disabled', async () => {
        const { bot, names } = setup({ features: { autoSummary: { enabled: false } } });
        await bot.commands.setsummarythread(fakeCtx({ text: '/setsummarythread' }));
        assert.ok(!names().includes('setAutoSummaryThread'));
    });

    test('/setsummarythread is refused for non-admins', async () => {
        const { bot, names } = setup({ isAdmin: false });
        await bot.commands.setsummarythread(fakeCtx({ text: '/setsummarythread' }));
        assert.ok(!names().includes('setAutoSummaryThread'));
    });

    test('/setfaq is ignored when faq is disabled', async () => {
        const { bot, names } = setup({ features: { faq: { enabled: false } } });
        await bot.commands.setfaq(fakeCtx({ text: '/setfaq' }));
        assert.ok(!names().includes('handleSetFaq'));
    });
});

describe('/edition (owner only)', () => {
    const withOwner = (t, id) => {
        const original = SETTINGS.BOT_OWNER_ID;
        SETTINGS.BOT_OWNER_ID = id;
        t.after(() => { SETTINGS.BOT_OWNER_ID = original; });
    };

    test('is silently ignored for anyone but the owner', async (t) => {
        withOwner(t, 4242);
        const { bot, names } = setup();
        const ctx = fakeCtx({ text: '/edition saas' });
        await bot.commands.edition(ctx);
        assert.equal(ctx.replies.length, 0);
        assert.ok(!names().includes('updateTenantSettings'));
    });

    test('switches the edition and invalidates the cache', async (t) => {
        withOwner(t, 1);
        const { bot, calls, names } = setup();
        const ctx = fakeCtx({ text: '/edition saas' });
        await bot.commands.edition(ctx);
        assert.deepEqual(calls.find((c) => c.name === 'updateTenantSettings').args, [-100, { edition: 'saas' }]);
        assert.ok(names().includes('invalidateTenantCache'));
        assert.match(ctx.replies[0].body, /dilirock → saas/);
    });

    test('shows usage for an unknown edition', async (t) => {
        withOwner(t, 1);
        const { bot, names } = setup();
        const ctx = fakeCtx({ text: '/edition nope' });
        await bot.commands.edition(ctx);
        assert.match(ctx.replies[0].body, /dilirock \| general \| saas/);
        assert.ok(!names().includes('updateTenantSettings'));
    });
});

describe('/help and /start', () => {
    test('/help lists only commands enabled for the chat', async () => {
        const { bot } = setup({ features: { memes: { enabled: false }, gpt: { enabled: true } } });
        const ctx = fakeCtx({ text: '/help' });
        await bot.commands.help(ctx);
        const body = ctx.replies[0].body;
        assert.match(body, /\/gpt/);
        assert.doesNotMatch(body, /\/someshit/);
    });

    test('/start includes the help text', async () => {
        const { bot } = setup();
        const ctx = fakeCtx({ text: '/start' });
        await bot.commands.start(ctx);
        assert.match(ctx.replies[0].body, /\/summary/);
        assert.doesNotMatch(ctx.replies[0].body, /\[\[missing:/);
    });
});
