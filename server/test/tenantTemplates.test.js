import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import { createTenantTemplatesRouter } from '../routes/tenantTemplates.js';

function createDatabase() {
    const db = new Database(':memory:');
    db.exec(`
        CREATE TABLE tenants (
            id INTEGER PRIMARY KEY,
            name TEXT,
            waba_id TEXT,
            phone_number_id TEXT
        );
        CREATE TABLE templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            language TEXT DEFAULT 'ar',
            category TEXT DEFAULT 'UTILITY',
            header_type TEXT DEFAULT 'none',
            header_content TEXT,
            body TEXT NOT NULL,
            footer TEXT,
            buttons TEXT,
            variables TEXT,
            status TEXT DEFAULT 'draft',
            meta_template_id TEXT,
            quality_score TEXT DEFAULT 'UNKNOWN',
            parameter_format TEXT DEFAULT 'positional',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (tenant_id, name, language)
        );
        CREATE TABLE activity_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER,
            tenant_name TEXT,
            event_type TEXT,
            description TEXT,
            status TEXT
        );
        INSERT INTO tenants VALUES
            (1, 'Tenant A', 'waba/A', 'phone-a'),
            (2, 'Tenant B', 'waba-b', 'phone-b');
        INSERT INTO templates (
            id, tenant_id, name, language, category, header_type,
            header_content, body, footer, buttons, variables, status
        ) VALUES
            (1, 1, 'welcome', 'ar', 'UTILITY', 'text', 'Header A', 'Old A', 'Footer A', '[]', '{}', 'draft'),
            (2, 2, 'welcome', 'ar', 'UTILITY', 'none', NULL, 'Tenant B', NULL, NULL, NULL, 'approved');
    `);
    return db;
}

const findRouteHandlers = (router, method, routePath) => {
    const layer = router.stack.find((item) => item.route?.path === routePath && item.route.methods?.[method]);
    assert.ok(layer, `Missing ${method.toUpperCase()} ${routePath}`);
    return layer.route.stack.map((item) => item.handle);
};

const invokeRoute = (router, method, routePath, request = {}) => new Promise((resolve, reject) => {
    const req = { body: {}, headers: {}, params: {}, query: {}, ...request };
    const res = {
        statusCode: 200,
        body: undefined,
        headers: {},
        set(name, value) {
            this.headers[name.toLowerCase()] = value;
            return this;
        },
        status(value) {
            this.statusCode = value;
            return this;
        },
        json(value) {
            this.body = value;
            resolve(this);
            return this;
        },
    };
    const handlers = findRouteHandlers(router, method, routePath);
    let index = 0;
    const next = error => {
        if (error) return reject(error);
        if (index >= handlers.length) return resolve(res);
        try {
            Promise.resolve(handlers[index++](req, res, next)).catch(reject);
        } catch (handlerError) {
            reject(handlerError);
        }
    };
    next();
});

function createRouter(db, overrides = {}) {
    return createTenantTemplatesRouter({
        database: db,
        accessTokenForTenant: tenantId => `token-${tenantId}`,
        requestMeta: async () => ({ ok: true, status: 200, data: {} }),
        apiBase: 'https://graph.test/v25.0',
        ...overrides,
    });
}

function addSenderNumbers(db) {
    db.exec(`
        CREATE TABLE tenant_whatsapp_numbers (
            id INTEGER PRIMARY KEY, tenant_id INTEGER, phone_number_id TEXT, waba_id TEXT,
            access_token_encrypted TEXT, is_active INTEGER, is_default INTEGER, created_at TEXT
        );
        INSERT INTO tenant_whatsapp_numbers VALUES
            (1, 1, 'phone-a', 'waba/A', 'source-token', 1, 1, '2026-01-01'),
            (2, 1, 'phone-target', 'waba-target', 'target-token', 1, 0, '2026-01-01'),
            (3, 1, 'phone-no-token', 'waba-other', NULL, 1, 0, '2026-01-01'),
            (4, 1, 'phone-no-waba', NULL, 'number-token', 1, 0, '2026-01-01'),
            (5, 2, 'phone-b', 'waba-b', 'other-token', 1, 1, '2026-01-01');
        UPDATE templates SET status = 'approved', meta_template_id = '1001' WHERE id = 1;
    `);
}

const senderRequest = phoneNumberId => ({
    user: { tenant_id: 1 },
    headers: { 'x-whatsapp-phone-number-id': phoneNumberId },
});

test('approved templates use the selected WABA and its live approvals without modifying the tenant catalog', async t => {
    const db = createDatabase();
    t.after(() => db.close());
    addSenderNumbers(db);
    const before = db.prepare('SELECT * FROM templates ORDER BY id').all();
    const calls = [];
    const router = createRouter(db, {
        requestMeta: async (url, init) => {
            const endpoint = new URL(url);
            calls.push({ endpoint, init });
            if (endpoint.pathname.includes('waba%2FA')) return { ok: true, status: 200, data: { data: [{
                id: '1001', name: 'welcome', language: 'ar', status: 'APPROVED',
                components: [{ type: 'BODY', text: 'Approved on source' }],
            }] } };
            if (endpoint.searchParams.has('after')) return { ok: true, status: 200, data: { data: [{
                id: '1004', name: 'account_reply', language: 'en_US', status: 'APPROVED', parameter_format: 'POSITIONAL',
                components: [{ type: 'HEADER', format: 'TEXT', text: 'Hello' }, { type: 'BODY', text: 'Reply' }],
            }] } };
            return { ok: true, status: 200, data: {
                data: [
                    { id: '1002', name: 'welcome', language: 'ar', status: 'PENDING' },
                    {
                        id: '1003', name: 'provider_only', language: 'ar', status: 'APPROVED', category: 'UTILITY', parameter_format: 'NAMED',
                        access_token: 'ignored-response-token',
                        components: [
                            { type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['private-example-handle'] } },
                            { type: 'BODY', text: 'إلى {{customer}}', example: { body_text: [['private-example-name']] } },
                            { type: 'FOOTER', text: 'خدمة العملاء' },
                            { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'عرض', url: 'https://example.test/{{1}}', example: ['private-example-url'] }] },
                        ],
                    },
                ],
                paging: { next: 'https://graph.test/v25.0/waba-target/message_templates?after=cursor-2&access_token=private-next-token&status=PENDING' },
            } };
        },
    });

    const target = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(target.statusCode, 200);
    assert.equal(target.headers['cache-control'], 'no-store');
    assert.equal(target.body.phone_number_id, 'phone-target');
    assert.deepEqual(target.body.templates.map(row => row.id), ['1003', '1004']);
    assert.deepEqual(target.body.templates[0], {
        id: '1003', name: 'provider_only', language: 'ar', status: 'approved', category: 'UTILITY',
        header_type: 'document', header_content: null, body: 'إلى {{customer}}', footer: 'خدمة العملاء',
        buttons: JSON.stringify([{ type: 'URL', text: 'عرض', url: 'https://example.test/{{1}}' }]),
        variables: null, parameter_format: 'named',
    });
    assert.equal(target.body.templates[1].header_content, 'Hello');
    assert.equal(target.body.templates[1].parameter_format, 'positional');
    assert.doesNotMatch(JSON.stringify(target.body), /private-example|response-token|private-next-token/);
    assert.deepEqual(calls.map(({ endpoint }) => endpoint.pathname), [
        '/v25.0/waba-target/message_templates', '/v25.0/waba-target/message_templates',
    ]);
    assert.ok(calls.every(({ endpoint, init }) => !endpoint.searchParams.has('status')
        && !endpoint.searchParams.has('access_token') && init.headers.Authorization === 'Bearer target-token'
        && init.redirect === 'error' && init.signal instanceof AbortSignal));
    assert.equal(calls[1].endpoint.searchParams.get('after'), 'cursor-2');

    const source = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-a'));
    assert.equal(source.body.phone_number_id, 'phone-a');
    assert.deepEqual(source.body.templates.map(row => row.id), ['1001']);
    assert.equal(calls[2].init.headers.Authorization, 'Bearer source-token');
    const foreign = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-b'));
    assert.equal(foreign.statusCode, 404);
    assert.equal(calls.length, 3);
    assert.deepEqual(db.prepare('SELECT * FROM templates ORDER BY id').all(), before);
    assert.equal(db.prepare('SELECT COUNT(*) count FROM activity_logs').get().count, 0);
});

test('approved template verification fails closed on absent credentials, unsafe paging or changed sender', async t => {
    const db = createDatabase();
    t.after(() => db.close());
    addSenderNumbers(db);
    const approvedRow = { id: '1003', name: 'provider_only', language: 'ar', status: 'APPROVED' };
    let mode = 'upstream';
    let calls = 0;
    const router = createRouter(db, {
        requestMeta: async () => {
            calls++;
            if (mode === 'upstream') return { ok: false, status: 403, error: { code: 200, message: 'private-token-in-upstream-error' } };
            if (mode === 'malformed') return { ok: true, status: 200, data: { data: [{ ...approvedRow, id: null }] } };
            if (mode === 'changed') db.prepare('UPDATE tenant_whatsapp_numbers SET waba_id = ? WHERE id = 2').run('waba-reassigned');
            const next = mode === 'unsafe' ? 'https://untrusted.test/message_templates?after=secret'
                : mode === 'repeated' ? 'https://graph.test/v25.0/waba-target/message_templates?after=same' : undefined;
            return { ok: true, status: 200, data: { data: [approvedRow], paging: { next } } };
        },
    });

    const noToken = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-no-token'));
    assert.equal(noToken.body.code, 'WHATSAPP_TOKEN_REQUIRED');
    const noWaba = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-no-waba'));
    assert.equal(noWaba.body.code, 'WHATSAPP_WABA_REQUIRED');
    assert.equal(calls, 0);

    const denied = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.body.details.code, 200);
    assert.doesNotMatch(JSON.stringify(denied.body), /private-token|welcome|provider_only/);
    mode = 'unsafe';
    const unsafe = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(unsafe.statusCode, 502);
    assert.equal(unsafe.body.code, 'WHATSAPP_TEMPLATES_UNAVAILABLE');
    assert.equal(calls, 2);

    mode = 'repeated';
    const repeated = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(repeated.statusCode, 502);
    assert.equal(calls, 4);
    mode = 'changed';
    const changed = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.body.code, 'WHATSAPP_SENDER_CHANGED');
    assert.equal(changed.headers['cache-control'], 'no-store');
    assert.equal(changed.body.templates, undefined);
    mode = 'malformed';
    const malformed = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(malformed.statusCode, 502);
    assert.equal(malformed.body.code, 'WHATSAPP_TEMPLATES_UNAVAILABLE');
    assert.equal(malformed.body.templates, undefined);
});

test('approved template listing covers the 6000-template account limit and rejects an incomplete listing', async t => {
    const db = createDatabase();
    t.after(() => db.close());
    addSenderNumbers(db);
    let moreBeyondLimit = false;
    let calls = 0;
    const router = createRouter(db, {
        requestMeta: async url => {
            calls++;
            const endpoint = new URL(url);
            const page = Number(endpoint.searchParams.get('after') || 0);
            const rows = Array.from({ length: 100 }, (_, index) => {
                const id = page * 100 + index + 1;
                return { id: String(id), name: `template_${id}`, language: 'ar', status: 'APPROVED' };
            });
            const next = page < 59 || moreBeyondLimit ? `${endpoint.origin}${endpoint.pathname}?after=${page + 1}` : undefined;
            return { ok: true, status: 200, data: { data: rows, paging: { next } } };
        },
    });

    const full = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(full.statusCode, 200);
    assert.equal(full.body.templates.length, 6000);
    assert.equal(full.body.templates.at(-1).id, '6000');
    assert.equal(calls, 60);

    moreBeyondLimit = true;
    const incomplete = await invokeRoute(router, 'get', '/templates/approved', senderRequest('phone-target'));
    assert.equal(incomplete.statusCode, 502);
    assert.equal(incomplete.body.code, 'WHATSAPP_TEMPLATES_UNAVAILABLE');
    assert.equal(incomplete.body.templates, undefined);
    assert.equal(calls, 120);
});

test('local template CRUD validates fields, preserves omitted values and enforces tenant ownership', async (t) => {
    const db = createDatabase();
    t.after(() => db.close());
    const router = createRouter(db);
    const deletePaths = router.stack
        .filter(layer => layer.route?.methods?.delete)
        .map(layer => layer.route.path);
    assert.ok(deletePaths.indexOf('/templates/delete-meta') < deletePaths.indexOf('/templates/:id'));

    const list = await invokeRoute(router, 'get', '/templates', {
        user: { tenant_id: 1 },
    });
    assert.deepEqual(list.body.map(template => template.id), [1]);
    const otherTenant = await invokeRoute(router, 'get', '/templates/:id', {
        user: { tenant_id: 1 },
        params: { id: '2' },
    });
    assert.equal(otherTenant.statusCode, 404);
    const malformed = await invokeRoute(router, 'get', '/templates/:id', {
        user: { tenant_id: 1 },
        params: { id: '1junk' },
    });
    assert.equal(malformed.statusCode, 400);

    const invalid = await invokeRoute(router, 'post', '/templates', {
        user: { tenant_id: 1 },
        body: { name: 'bad', body: 'Body', category: 'NOT_REAL' },
    });
    assert.equal(invalid.statusCode, 400);
    const created = await invokeRoute(router, 'post', '/templates', {
        user: { tenant_id: 1 },
        body: {
            name: 'new_template',
            body: 'New body',
            category: 'marketing',
            buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }],
        },
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.tenant_id, 1);
    assert.equal(created.body.category, 'MARKETING');
    const duplicate = await invokeRoute(router, 'post', '/templates', {
        user: { tenant_id: 1 },
        body: { name: 'new_template', body: 'Again' },
    });
    assert.equal(duplicate.statusCode, 409);

    const updated = await invokeRoute(router, 'put', '/templates/:id', {
        user: { tenant_id: 1 },
        params: { id: '1' },
        body: { body: 'Updated only' },
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.body.body, 'Updated only');
    assert.equal(updated.body.header_content, 'Header A');
    assert.equal(updated.body.footer, 'Footer A');
    assert.equal(updated.body.buttons, '[]');
    const crossDelete = await invokeRoute(router, 'delete', '/templates/:id', {
        user: { tenant_id: 1 },
        params: { id: '2' },
    });
    assert.equal(crossDelete.statusCode, 404);
    assert.equal(db.prepare('SELECT body FROM templates WHERE id = 2').get().body, 'Tenant B');
});

test('template sync follows only same-origin Meta pagination and upserts within the tenant', async (t) => {
    const db = createDatabase();
    t.after(() => db.close());
    const calls = [];
    const responses = [
        {
            ok: true,
            status: 200,
            data: {
                data: [{
                    id: 'meta-1',
                    name: 'welcome',
                    language: 'ar',
                    category: 'UTILITY',
                    status: 'APPROVED',
                    components: [{ type: 'BODY', text: 'Updated from Meta' }],
                    quality_score: { score: 'GREEN' },
                    parameter_format: 'named',
                }],
                paging: {
                    next: 'https://graph.test/v25.0/waba%2FA/message_templates?after=cursor-2&access_token=private-token',
                },
            },
        },
        {
            ok: true,
            status: 200,
            data: {
                data: [{
                    id: 'meta-2',
                    name: 'new_meta',
                    language: 'en_US',
                    category: 'MARKETING',
                    status: 'PENDING',
                    components: [
                        { type: 'HEADER', format: 'TEXT', text: 'Hello' },
                        { type: 'BODY', text: 'Meta body' },
                        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Open' }] },
                    ],
                }],
            },
        },
    ];
    const router = createRouter(db, {
        requestMeta: async (url, init) => {
            calls.push({ url, init });
            return responses.shift();
        },
    });
    const result = await invokeRoute(router, 'post', '/templates/sync', {
        user: { tenant_id: 1 },
    });
    assert.equal(result.statusCode, 200);
    assert.deepEqual({
        synced: result.body.synced,
        created: result.body.created,
        updated: result.body.updated,
        unchanged: result.body.unchanged,
    }, { synced: 2, created: 1, updated: 1, unchanged: 0 });
    assert.equal(calls.length, 2);
    const secondUrl = new URL(calls[1].url);
    assert.equal(secondUrl.pathname, '/v25.0/waba%2FA/message_templates');
    assert.equal(secondUrl.searchParams.get('after'), 'cursor-2');
    assert.equal(secondUrl.searchParams.get('access_token'), null);
    assert.ok(!calls[1].url.includes('private-token'));
    assert.ok(calls.every(call => call.init.headers.Authorization === 'Bearer token-1'));
    assert.equal(db.prepare("SELECT body FROM templates WHERE tenant_id = 1 AND name = 'welcome'").get().body, 'Updated from Meta');
    assert.equal(db.prepare("SELECT quality_score FROM templates WHERE tenant_id = 1 AND name = 'welcome'").get().quality_score, 'GREEN');
    assert.equal(db.prepare("SELECT body FROM templates WHERE tenant_id = 2 AND name = 'welcome'").get().body, 'Tenant B');

    const unsafeRouter = createRouter(db, {
        requestMeta: async () => ({
            ok: true,
            status: 200,
            data: { data: [], paging: { next: 'https://attacker.test/steal' } },
        }),
    });
    const unsafe = await invokeRoute(unsafeRouter, 'post', '/templates/sync', {
        user: { tenant_id: 2 },
    });
    assert.equal(unsafe.statusCode, 502);
    assert.match(unsafe.body.error, /invalid pagination URL/);
});

test('template import parses Meta components and rejects tenant-local duplicates', async (t) => {
    const db = createDatabase();
    t.after(() => db.close());
    const router = createRouter(db);
    const imported = await invokeRoute(router, 'post', '/templates/import', {
        user: { tenant_id: 1 },
        body: {
            name: 'imported',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            components: [
                { type: 'HEADER', format: 'TEXT', text: 'Imported header' },
                { type: 'BODY', text: 'Imported body' },
                { type: 'FOOTER', text: 'Imported footer' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Visit', url: 'https://example.test' }] },
            ],
        },
    });
    assert.equal(imported.statusCode, 201);
    assert.equal(imported.body.tenant_id, 1);
    assert.equal(imported.body.header_type, 'text');
    assert.equal(imported.body.header_content, 'Imported header');
    assert.equal(imported.body.body, 'Imported body');
    assert.equal(JSON.parse(imported.body.buttons)[0].type, 'URL');
    const duplicate = await invokeRoute(router, 'post', '/templates/import', {
        user: { tenant_id: 1 },
        body: { name: 'imported', language: 'en_US', category: 'UTILITY' },
    });
    assert.equal(duplicate.statusCode, 409);
});

test('Meta template create and literal delete use tenant credentials without cross-tenant deletion', async (t) => {
    const db = createDatabase();
    t.after(() => db.close());
    const calls = [];
    const router = createRouter(db, {
        requestMeta: async (url, init) => {
            calls.push({ url, init });
            return { ok: true, status: 200, data: { id: 'meta-created', success: true } };
        },
    });
    const created = await invokeRoute(router, 'post', '/templates/create-meta', {
        user: { tenant_id: 1 },
        body: {
            name: 'meta_new',
            language: 'ar',
            category: 'UTILITY',
            components: [{ type: 'BODY', text: 'Body' }],
            parameter_format: 'positional',
        },
    });
    assert.equal(created.statusCode, 200);
    assert.match(calls[0].url, /\/waba%2FA\/message_templates$/);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer token-1');
    assert.equal(JSON.parse(calls[0].init.body).name, 'meta_new');

    const deleted = await invokeRoute(router, 'delete', '/templates/delete-meta', {
        user: { tenant_id: 1 },
        query: { name: 'welcome' },
    });
    assert.equal(deleted.statusCode, 200);
    assert.match(calls[1].url, /\/waba%2FA\/message_templates\?name=welcome$/);
    assert.equal(calls[1].init.headers.Authorization, 'Bearer token-1');
    assert.equal(db.prepare("SELECT COUNT(*) count FROM templates WHERE tenant_id = 1 AND name = 'welcome'").get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) count FROM templates WHERE tenant_id = 2 AND name = 'welcome'").get().count, 1);
    assert.equal(db.prepare("SELECT tenant_id FROM activity_logs WHERE event_type = 'template_deleted_meta'").get().tenant_id, 1);
});
