import { useEffect, useState } from 'react';
import api from '../../api';

const emptyTemplates = [];

export function useApprovedWhatsAppTemplates(phoneNumberId) {
    const [result, setResult] = useState(null);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        if (!phoneNumberId) return undefined;
        let current = true;
        api.getPortalApprovedWhatsAppTemplates(phoneNumberId).then(templates => {
            if (current) setResult({ phoneNumberId, revision, status: 'ready', templates });
        }).catch(() => {
            if (current) setResult({ phoneNumberId, revision, status: 'error', templates: emptyTemplates });
        });
        return () => { current = false; };
    }, [phoneNumberId, revision]);

    const catalog = result && result.phoneNumberId === phoneNumberId && result.revision === revision ? result : null;
    return {
        phoneNumberId,
        status: catalog?.status ?? (phoneNumberId ? 'loading' : 'idle'),
        templates: catalog?.templates ?? emptyTemplates,
        retry: () => setRevision(value => value + 1),
    };
}
