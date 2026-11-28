// bully, cigarette, beer, gpt, help, jokes, memes, commandFeatureRegistry.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { src, loadWithStubs, fakeOpenAI, fakeCtx, fakeTenant, fakeBot } = require('./helpers');
const { EDITION_PRESETS } = require('../src/core/editionPresets');
const ruLocale = require('../src/i18n/locales/dilirock/ru.json');

function loadWithOpenAI(file) {
    const openai = fakeOpenAI();
    const mod = loadWithStubs(src(file), { openai: openai.OpenAI });
    return { ...mod, openai: openai.state };
}

describe('bully: shouldRandomBully', () => {
    const config = { minInterval: 70, jitter: 15 };

    function callsUntilTrue(shouldRandomBully, chatId = -1, cfg = config, limit = 500) {
        for (let i = 1; i <= limit; i++) if (shouldRandomBully(chatId, cfg)) return i;
        return -1;
    }

    test('fires after minInterval messages at the low end of the jitter', (t) => {
        t.mock.method(Math, 'random', () => 0);
        assert.equal(callsUntilTrue(loadWithOpenAI('features/bully.js').shouldRandomBully), 70);
    });

    test('fires after minInterval + jitter - 1 messages at the high end', (t) => {
        t.mock.method(Math, 'random', () => 0.9999);
        assert.equal(callsUntilTrue(loadWithOpenAI('features/bully.js').shouldRandomBully), 84);
    });

    test('resets the counter after firing', (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { shouldRandomBully } = loadWithOpenAI('features/bully.js');
        assert.equal(callsUntilTrue(shouldRandomBully), 70);
        assert.equal(callsUntilTrue(shouldRandomBully), 70);
    });

    test('counts each chat separately', (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { shouldRandomBully } = loadWithOpenAI('features/bully.js');
        for (let i = 0; i < 69; i++) shouldRandomBully(-1, config);
        assert.equal(shouldRandomBully(-2, config), false, 'other chat starts from zero');
        assert.equal(shouldRandomBully(-1, config), true);
    });

    test('respects the tenant minInterval / jitter', (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { shouldRandomBully } = loadWithOpenAI('features/bully.js');
        assert.equal(callsUntilTrue(shouldRandomBully, -1, { minInterval: 5, jitter: 3 }), 5);
    });

    test('enabling bully on a preset without minInterval/jitter (saas) still fires', { todo: 'BUG: saas bully preset has no minInterval/jitter; enabling it via /settings makes the counter compare against NaN, so it never fires' }, (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { shouldRandomBully } = loadWithOpenAI('features/bully.js');
        assert.notEqual(callsUntilTrue(shouldRandomBully, -1, EDITION_PRESETS.saas.features.bully), -1);
    });
});

describe('bully: randomBully', () => {
    test('replies to the message with a locale phrase, addressing the author by name', async (t) => {
        t.mock.method(Math, 'random', () => 0);
        const { randomBully } = loadWithOpenAI('features/bully.js');
        const ctx = fakeCtx({ text: 'hi', from: { id: 1, first_name: 'Petya' } });
        await randomBully(ctx, fakeTenant());
        assert.equal(ctx.replies[0].body, `Petya, ${ruLocale.bullyRandomPhrases[0]}`);
        assert.equal(ctx.replies[0].opts.reply_to_message_id, 10);
    });

    test('uses a fallback name when the author has none', async () => {
        const { randomBully } = loadWithOpenAI('features/bully.js');
        const ctx = fakeCtx({ text: 'hi', from: { id: 1 } });
        await randomBully(ctx, fakeTenant());
        assert.match(ctx.replies[0].body, /^dude, /);
    });
});

describe('bully: handleRoast', () => {
    test('asks for a target when there is none, without calling the API', async () => {
        const { handleRoast, openai } = loadWithOpenAI('features/bully.js');
        const ctx = fakeCtx({ text: '/roast' });
        await handleRoast(ctx, fakeTenant());
        assert.equal(openai.calls.length, 0);
        assert.equal(ctx.replies[0].body, ruLocale.roastNoTarget);
    });

    test('roasts the replied-to message in preference to the argument', async () => {
        const { handleRoast, openai } = loadWithOpenAI('features/bully.js');
        openai.nextContent = 'burn';
        const ctx = fakeCtx({ text: '/roast ignored', replyTo: { text: 'target text' } });
        await handleRoast(ctx, fakeTenant());
        assert.match(openai.calls[0].messages[1].content, /target text/);
        assert.doesNotMatch(openai.calls[0].messages[1].content, /ignored/);
        assert.equal(ctx.replies[0].body, 'burn');
    });

    test('roasts the command argument when not replying', async () => {
        const { handleRoast, openai } = loadWithOpenAI('features/bully.js');
        const ctx = fakeCtx({ text: '/roast my lineup idea' });
        await handleRoast(ctx, fakeTenant());
        assert.match(openai.calls[0].messages[1].content, /my lineup idea/);
    });

    test('uses the tenant bully prompt, with the intensity modifier', async () => {
        const { handleRoast, openai } = loadWithOpenAI('features/bully.js');
        await handleRoast(fakeCtx({ text: '/roast x' }), fakeTenant({ intensity: 'hard' }));
        const system = openai.calls[0].messages[0].content;
        assert.ok(system.startsWith(ruLocale.prompts.bully));
        assert.ok(system.endsWith(ruLocale.intensityModifiers.hard));
    });

    test('falls back to a canned line when the model returns nothing', async () => {
        const { handleRoast, openai } = loadWithOpenAI('features/bully.js');
        openai.nextContent = '   ';
        const ctx = fakeCtx({ text: '/roast x' });
        await handleRoast(ctx, fakeTenant());
        assert.equal(ctx.replies[0].body, 'meh.');
    });
});

describe('bully: handleReply', () => {
    test('ignores non-text replies', async () => {
        const { handleReply, openai } = loadWithOpenAI('features/bully.js');
        const ctx = fakeCtx({ text: undefined });
        await handleReply(ctx, fakeTenant());
        assert.equal(openai.calls.length, 0);
        assert.equal(ctx.replies.length, 0);
    });

    test('answers with the model output, including the author name in the prompt', async () => {
        const { handleReply, openai } = loadWithOpenAI('features/bully.js');
        openai.nextContent = 'отстань';
        const ctx = fakeCtx({ text: 'ты кто', from: { id: 1, first_name: 'Masha' } });
        await handleReply(ctx, fakeTenant());
        assert.equal(openai.calls[0].messages[1].content, 'Masha writes to you: "ты кто"');
        assert.equal(ctx.replies[0].body, 'отстань');
        assert.equal(ctx.replies[0].opts.reply_to_message_id, 10);
    });
});

// cigarette.js and beer.js share the same "first presser wins" mechanic.
for (const kind of [
    { name: 'cigarette', file: 'features/cigarette.js', create: 'createCigaretteRequest', give: 'tryGiveCigarette', request: 'requestCigarette', register: 'registerCigaretteHandlers', action: 'give_cigarette', key: 'cigarette' },
    { name: 'beer', file: 'features/beer.js', create: 'createBeerRequest', give: 'tryGiveBeer', request: 'requestBeer', register: 'registerBeerHandlers', action: 'give_beer', key: 'beer' },
]) {
    describe(kind.name, () => {
        const str = (suffix, params = {}) => ruLocale[`${kind.key}${suffix}`].replace(/\{(\w+)\}/g, (_, k) => params[k]);

        function load({ won = true } = {}) {
            const calls = [];
            const db = {
                [kind.create]: async (args) => { calls.push(['create', args]); },
                [kind.give]: async (args) => { calls.push(['give', args]); return won; },
            };
            const mod = loadWithStubs(src(kind.file), {
                [src('core/db.js')]: db,
                [src('core/resolveTenant.js')]: { resolveTenant: async () => fakeTenant() },
            });
            return { ...mod, calls };
        }

        function callbackCtx(from = { id: 7, first_name: 'Dima' }) {
            const ctx = { chat: { id: -100 }, from, callbackQuery: { message: { message_id: 321 } }, answers: [], edits: [] };
            ctx.answerCbQuery = async (text) => { ctx.answers.push(text); };
            ctx.editMessageText = async (text) => { ctx.edits.push(text); };
            return ctx;
        }

        function press(mod, ctx) {
            const bot = fakeBot();
            mod[kind.register](bot);
            return bot.actions[kind.action](ctx);
        }

        test('the request sends a message with a button and records the event', async () => {
            const mod = load();
            const ctx = fakeCtx({ text: 'hi' });
            await mod[kind.request](ctx, fakeTenant());

            const { body, opts } = ctx.replies[0];
            assert.equal(body, str('Request'));
            const button = opts.reply_markup.inline_keyboard[0][0];
            assert.equal(button.text, str('ButtonLabel'));
            assert.equal(button.callback_data, kind.action);
            assert.deepEqual(mod.calls, [['create', { chatId: -100, botMsgId: 5001 }]]);
        });

        test('the first presser wins: thanks them by name and removes the button', async () => {
            const mod = load({ won: true });
            const ctx = callbackCtx();
            await press(mod, ctx);
            assert.deepEqual(mod.calls[0], ['give', { chatId: -100, botMsgId: 321, userId: 7, firstName: 'Dima' }]);
            assert.deepEqual(ctx.answers, [undefined]);
            assert.equal(ctx.edits[0], str('GivenThanks', { firstName: 'Dima' }));
        });

        test('later pressers get a popup and the message is left alone', async () => {
            const mod = load({ won: false });
            const ctx = callbackCtx();
            await press(mod, ctx);
            assert.equal(ctx.answers[0], str('AlreadyGiven'));
            assert.equal(ctx.edits.length, 0);
        });

        test('falls back to username, then "Someone", for the giver name', async () => {
            const mod = load();
            await press(mod, callbackCtx({ id: 1, username: 'dimon' }));
            await press(mod, callbackCtx({ id: 2 }));
            assert.equal(mod.calls[0][1].firstName, 'dimon');
            assert.equal(mod.calls[1][1].firstName, 'Someone');
        });

        test('errors in the callback are logged, not thrown', async (t) => {
            t.mock.method(console, 'error', () => {});
            const mod = load();
            const ctx = callbackCtx();
            ctx.editMessageText = async () => { throw new Error('message is not modified'); };
            await assert.doesNotReject(press(mod, ctx));
        });
    });
}

describe('gpt', () => {
    test('asks for a question when there is none, without calling the API', async () => {
        const { handleGpt, openai } = loadWithOpenAI('features/gpt.js');
        const ctx = fakeCtx({ text: '/gpt   ' });
        await handleGpt(ctx, fakeTenant());
        assert.equal(openai.calls.length, 0);
        assert.equal(ctx.replies[0].body, ruLocale.gptNoQuestion);
    });

    test('sends the question with the gpt prompt and replies with the answer', async () => {
        const { handleGpt, openai } = loadWithOpenAI('features/gpt.js');
        openai.nextContent = ' 42 ';
        const ctx = fakeCtx({ text: '/gpt what is the answer' });
        await handleGpt(ctx, fakeTenant());
        assert.equal(openai.calls[0].messages[1].content, 'what is the answer');
        assert.ok(openai.calls[0].messages[0].content.startsWith(ruLocale.prompts.gpt));
        assert.equal(ctx.replies[0].body, '42');
        assert.equal(ctx.replies[0].opts.reply_to_message_id, 10);
    });

    test('falls back to a locale string when the model returns nothing', async () => {
        const { handleGpt, openai } = loadWithOpenAI('features/gpt.js');
        openai.nextContent = '';
        const ctx = fakeCtx({ text: '/gpt hi' });
        await handleGpt(ctx, fakeTenant());
        assert.equal(ctx.replies[0].body, ruLocale.emptyModelResponse);
    });
});

describe('help', () => {
    const { buildHelpText } = require('../src/features/help');

    test('starts with the intro and always lists /summary and /settings', () => {
        const all = Object.fromEntries(Object.keys(EDITION_PRESETS.dilirock.features).map((k) => [k, { enabled: false }]));
        const text = buildHelpText(fakeTenant({ features: all }));
        assert.ok(text.startsWith(`${ruLocale.helpIntro}\n`));
        assert.ok(text.includes(ruLocale.helpSummaryDefault));
        assert.ok(text.includes(ruLocale.helpSettings));
        assert.ok(!text.includes(ruLocale.helpJoke));
    });

    test('lists a feature command only when that feature is enabled', () => {
        const on = buildHelpText(fakeTenant({ features: { gpt: { enabled: true } } }));
        const off = buildHelpText(fakeTenant({ features: { gpt: { enabled: false } } }));
        assert.ok(on.includes(ruLocale.helpGpt));
        assert.ok(!off.includes(ruLocale.helpGpt));
    });

    test.todo('/summary is hidden when the summary feature is disabled (currently always shown, e.g. in the general edition)');
});

describe('jokes', () => {
    const jokes = JSON.parse(fs.readFileSync(path.join(__dirname, '../content/jokes.json'), 'utf-8'));

    test('jokes.json entries have unique ids and non-empty text', () => {
        assert.ok(jokes.length > 0);
        assert.equal(new Set(jokes.map((j) => j.id)).size, jokes.length);
        for (const j of jokes) assert.ok(typeof j.text === 'string' && j.text.trim().length > 0, `joke ${j.id}`);
    });

    test('getRandomJoke returns one of the jokes', () => {
        const { getRandomJoke } = require('../src/features/jokes');
        const texts = new Set(jokes.map((j) => j.text));
        for (let i = 0; i < 20; i++) assert.ok(texts.has(getRandomJoke()));
    });
});

describe('memes', () => {
    const MEDIA_DIR = path.join(__dirname, '../media/memes');

    function loadMemes(t, files) {
        const realExists = fs.existsSync;
        const realReaddir = fs.readdirSync;
        t.mock.method(fs, 'existsSync', (p) => (p === MEDIA_DIR ? files !== null : realExists(p)));
        t.mock.method(fs, 'readdirSync', (p, ...rest) => (p === MEDIA_DIR ? files : realReaddir(p, ...rest)));
        return loadWithStubs(src('features/memes.js'));
    }

    test('returns null when the media folder does not exist', (t) => {
        assert.equal(loadMemes(t, null).getRandomMeme(), null);
    });

    test('returns null when the folder has no images', (t) => {
        assert.equal(loadMemes(t, ['readme.txt']).getRandomMeme(), null);
    });

    test('picks an image file from the folder', (t) => {
        t.mock.method(Math, 'random', () => 0.99);
        const meme = loadMemes(t, ['a.txt', 'one.jpg', 'two.PNG']).getRandomMeme();
        assert.equal(meme, path.join(MEDIA_DIR, 'two.PNG'));
    });

    test.todo('/someshit serves the per-chat pool loaded with /loadsomeshit (README documents it; not implemented in this tree)');
});

describe('commandFeatureRegistry', () => {
    function loadRegistry(meme = null) {
        return loadWithStubs(src('commandFeatureRegistry.js'), {
            [src('features/bully.js')]: { handleRoast: async () => {} },
            [src('features/gpt.js')]: { handleGpt: async () => {} },
            [src('features/memes.js')]: { getRandomMeme: () => meme },
        }).COMMAND_FEATURES;
    }

    test('commands are unique and map to features every edition defines', () => {
        const COMMAND_FEATURES = loadRegistry();
        const commands = COMMAND_FEATURES.map((c) => c.command);
        assert.equal(new Set(commands).size, commands.length);
        for (const { command, feature, handler } of COMMAND_FEATURES) {
            assert.equal(typeof handler, 'function', command);
            for (const [edition, preset] of Object.entries(EDITION_PRESETS)) {
                assert.ok(feature in preset.features, `/${command} -> "${feature}" missing from ${edition}`);
            }
        }
    });

    test('commands do not collide with the ones handlers.js registers itself', () => {
        const COMMAND_FEATURES = loadRegistry();
        for (const reserved of ['summary', 'start', 'help', 'settings', 'setfaq', 'setsummarythread', 'edition']) {
            assert.ok(!COMMAND_FEATURES.some((c) => c.command === reserved), reserved);
        }
    });

    test('/joke replies with a joke', async () => {
        const ctx = fakeCtx({ text: '/joke' });
        await loadRegistry().find((c) => c.command === 'joke').handler(ctx, fakeTenant());
        assert.equal(typeof ctx.replies[0].body, 'string');
    });

    test('/someshit sends a photo when one is available', async () => {
        const ctx = fakeCtx({ text: '/someshit' });
        await loadRegistry('/tmp/x.jpg').find((c) => c.command === 'someshit').handler(ctx, fakeTenant());
        assert.deepEqual(ctx.replies[0].photo, { source: '/tmp/x.jpg' });
    });

    test('/someshit says so when there are no memes', async () => {
        const ctx = fakeCtx({ text: '/someshit' });
        await loadRegistry(null).find((c) => c.command === 'someshit').handler(ctx, fakeTenant());
        assert.equal(ctx.replies[0].body, ruLocale.memesEmpty);
    });
});
