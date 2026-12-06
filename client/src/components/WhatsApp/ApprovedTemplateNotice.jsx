import React from 'react';
import { Alert, Button, Typography } from '@mui/material';
import { tx } from '../../i18n/tx';

export default function ApprovedTemplateNotice({ catalog }) {
    switch (catalog.status) {
        case 'loading':
            return <Typography role="status" color="text.secondary">{tx('inbox.senderTemplatesLoading')}</Typography>;
        case 'error':
            return <Alert severity="error" action={<Button color="inherit" size="small" onClick={catalog.retry}>{tx('common.retry')}</Button>}>
                {tx('inbox.senderTemplatesUnavailable')}
            </Alert>;
        case 'idle':
            return <Typography color="text.secondary">{tx('inbox.senderTemplatesSelectNumber')}</Typography>;
        default:
            return catalog.templates.length === 0
                ? <Typography color="text.secondary">{tx('inbox.senderTemplatesEmpty')}</Typography>
                : null;
    }
}
