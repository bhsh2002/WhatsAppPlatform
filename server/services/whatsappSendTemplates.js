import { META_API_BASE } from '../config/index.js';
import { requestMetaJson } from './metaHttp.js';
import { safeMetaNextPageUrl } from './metaPagination.js';

const TEMPLATE_PAGE_SIZE = 100;
const MAX_TEMPLATE_PAGES = 60;
const TEMPLATE_LIST_TIMEOUT_MS = 25_000;
const TEMPLATE_SELECTION_TIMEOUT_MS = 8_000;
const META_TEMPLATE_FIELDS = 'id,name,language,status,category,components,parameter_format';
const BUTTON_FIELDS = ['type', 'text', 'url', 'phone_number'];
const TEMPLATES_UNAVAILABLE = Object.freeze({
    ok: false,
    status: 502,
    code: 'WHATSAPP_TEMPLATES_UNAVAILABLE',
    message: 'تعذّر التحقق من القوالب المعتمدة لهذا الرقم.',
});

export const parseMetaTemplateComponents = components => {
    let headerType = 'none';
    let headerContent = '';
    let body = '';
    let footer = '';
    let buttons = null;
    for (const component of Array.isArray(components) ? components : []) {
        if (!component || typeof component !== 'object') continue;
        switch (String(component.type || '').toUpperCase()) {
            case 'HEADER':
                headerType = String(component.format || 'text').toLowerCase();
                headerContent = headerType === 'text'
                    ? component.text || ''
                    : component.example?.header_handle?.[0] || '';
                break;
            case 'BODY':
                body = component.text || '';
                break;
            case 'FOOTER':
                footer = component.text || '';
                break;
            case 'BUTTONS':
                buttons = component.buttons || [];
                break;
            default:
                break;
        }
    }
    return { headerType, headerContent, body, footer, buttons };
};

const validTemplateIdentity = ({ id, name, language }) => typeof id === 'string' && /^[1-9]\d{0,63}$/.test(id)
    && typeof name === 'string' && /^[a-z0-9_]{1,512}$/.test(name)
    && typeof language === 'string' && language.length <= 32 && /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/.test(language);

const approvedTemplate = row => {
    if (!validTemplateIdentity(row)) return null;

    const { headerType, headerContent, body, footer, buttons } = parseMetaTemplateComponents(row.components);
    return {
        id: row.id,
        name: row.name,
        language: row.language,
        status: 'approved',
        category: typeof row.category === 'string' ? row.category.toUpperCase() : null,
        header_type: headerType,
        header_content: headerType === 'text' && typeof headerContent === 'string' ? headerContent : null,
        body: typeof body === 'string' ? body : '',
        footer: typeof footer === 'string' ? footer : '',
        buttons: Array.isArray(buttons) ? JSON.stringify(buttons.map(button => Object.fromEntries(
            BUTTON_FIELDS.filter(field => typeof button?.[field] === 'string').map(field => [field, button[field]])
        ))) : null,
        variables: null,
        parameter_format: typeof row.parameter_format === 'string' && row.parameter_format.toLowerCase() === 'named'
            ? 'named' : 'positional',
    };
};

export const loadApprovedWhatsAppTemplates = async ({
    context,
    requestMeta = requestMetaJson,
    apiBase = META_API_BASE,
    name,
}) => {
    if (!context?.wabaId) return {
        ok: false, status: 400, code: 'WHATSAPP_WABA_REQUIRED', message: 'لا يوجد حساب واتساب مرتبط بالرقم المحدد.',
    };
    if (!context.accessToken) return {
        ok: false, status: 400, code: 'WHATSAPP_TOKEN_REQUIRED', message: 'رمز وصول واتساب غير متوفر للرقم المحدد.',
    };

    const endpoint = new URL(`${apiBase}/${encodeURIComponent(context.wabaId)}/message_templates`);
    endpoint.searchParams.set('fields', META_TEMPLATE_FIELDS);
    endpoint.searchParams.set('limit', String(TEMPLATE_PAGE_SIZE));
    if (name) endpoint.searchParams.set('name', name);

    const initialUrl = endpoint.toString();
    const visited = new Set([initialUrl]);
    const templates = new Map();
    const signal = AbortSignal.timeout(name ? TEMPLATE_SELECTION_TIMEOUT_MS : TEMPLATE_LIST_TIMEOUT_MS);
    let url = initialUrl;

    try {
        for (let page = 0; page < MAX_TEMPLATE_PAGES; page++) {
            const result = await requestMeta(url, {
                headers: { Authorization: `Bearer ${context.accessToken}` },
                redirect: 'error',
                signal,
            });
            if (typeof result?.ok !== 'boolean') return TEMPLATES_UNAVAILABLE;
            if (!result.ok) return result;
            const rows = result.data?.data;
            if (!Array.isArray(rows) || rows.length > TEMPLATE_PAGE_SIZE) return TEMPLATES_UNAVAILABLE;
            for (const row of rows) {
                if (typeof row?.status !== 'string') return TEMPLATES_UNAVAILABLE;
                if (row.status.toUpperCase() !== 'APPROVED' || (name && row.name !== name)) continue;
                const template = approvedTemplate(row);
                if (!template) return TEMPLATES_UNAVAILABLE;
                templates.set(template.id, template);
            }

            const next = result.data?.paging?.next;
            if (!next) return { ok: true, templates: [...templates.values()] };
            url = safeMetaNextPageUrl(next, initialUrl);
            if (!url || visited.has(url)) return TEMPLATES_UNAVAILABLE;
            visited.add(url);
        }
    } catch {
        return TEMPLATES_UNAVAILABLE;
    }
    return TEMPLATES_UNAVAILABLE;
};

export const selectApprovedWhatsAppTemplate = async ({ context, requestMeta, apiBase, id, name, language }) => {
    if (!validTemplateIdentity({ id, name, language })) return {
        ok: false, status: 400, code: 'WHATSAPP_TEMPLATE_SELECTION_INVALID', message: 'بيانات القالب المحدد غير صالحة.',
    };
    const result = await loadApprovedWhatsAppTemplates({ context, requestMeta, apiBase, name });
    if (!result.ok) return result;
    const template = result.templates.find(row => row.id === id && row.name === name && row.language === language);
    if (!template) return {
        ok: false, status: 409, code: 'WHATSAPP_TEMPLATE_NOT_APPROVED_FOR_SENDER',
        message: 'هذا القالب غير معتمد للرقم المحدد بهذه اللغة.',
    };
    return { ok: true, template };
};
