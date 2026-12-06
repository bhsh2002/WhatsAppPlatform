import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Paper, Typography, TextField, Button, FormControl, InputLabel, MenuItem, CircularProgress, Alert, Chip, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Stepper, Step, StepLabel, Card, CardContent, Divider, LinearProgress, ToggleButton, ToggleButtonGroup, Tooltip } from '@mui/material';
import Select from '../../components/Form/AccessibleSelect';
import { Campaign as CampaignIcon, Send as SendIcon, CheckCircle as SuccessIcon, Error as ErrorIcon, TextFields as StaticIcon, Person as ContactIcon, AttachFile as AttachFileIcon } from '@mui/icons-material';
import api from '../../api';
import { tx } from "../../i18n/tx";
import ApprovedTemplateNotice from '../../components/WhatsApp/ApprovedTemplateNotice';
import { useWhatsAppNumbers } from '../../context/WhatsAppNumberContext';
import { BroadcastRecipientsStep } from '../Broadcast/BroadcastRecipientsStep';
import {
  MEDIA_ACCEPT,
  MEDIA_HEADER_TYPES,
  buildBroadcastRecipients,
  extractNumberedVariables,
  filterBroadcastContacts,
  getBroadcastContactFields,
  getBroadcastContactLabels,
  getBroadcastMediaLabels,
  previewBroadcastBody
} from '../Broadcast/broadcastConfig';
import { useApprovedWhatsAppTemplates } from './useApprovedWhatsAppTemplates';
function extractAllVariables(template) {
  const result = {
    header: [],
    body: [],
    buttons: []
  };
  if (!template) return result;
  if (template.body) {
    result.body = extractNumberedVariables(template.body);
  }
  if (template.header_type === 'text' && template.header_content) {
    result.header = extractNumberedVariables(template.header_content);
  } else if (MEDIA_HEADER_TYPES.includes(template.header_type?.toLowerCase?.())) {
    result.header = ['MEDIA_LINK'];
  }
  if (template.buttons) {
    try {
      const buttons = typeof template.buttons === 'string' ? JSON.parse(template.buttons) : template.buttons;
      if (Array.isArray(buttons)) {
        buttons.forEach((btn, index) => {
          if (btn.type === 'URL' && btn.url) {
            const variables = extractNumberedVariables(btn.url);
            if (variables.length > 0) {
              result.buttons.push({
                index: String(index),
                sub_type: 'url',
                text: btn.text,
                url: btn.url,
                variables
              });
            }
          }
          if (btn.type === 'OTP' || btn.type === 'COPY_CODE' || btn.type === 'otp') {
            result.buttons.push({
              index: String(index),
              sub_type: 'url',
              text: btn.text || 'Copy Code',
              isOtp: true,
              variables: [1]
            });
          }
        });
      }
    } catch (_) {/* ignored */}
  }
  return result;
}
const TenantBroadcast = () => {
  const { selectedPhoneNumberId } = useWhatsAppNumbers();
  const templateCatalog = useApprovedWhatsAppTemplates(selectedPhoneNumberId);
  const { templates } = templateCatalog;
  const [activeStep, setActiveStep] = useState(0);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const selectedTemplate = templates.find(template => template.id === selectedTemplateId);
  const [variableConfigs, setVariableConfigs] = useState({});
  const [recipientsTab, setRecipientsTab] = useState(0);
  const [recipientsText, setRecipientsText] = useState('');
  const [contacts, setContacts] = useState([]);
  const [selectedContactIds, setSelectedContactIds] = useState(new Set());
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [labelFilter, setLabelFilter] = useState('');
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [progressPct, setProgressPct] = useState(0);
  const mounted = useRef(false);
  const jobPoll = useRef(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearInterval(jobPoll.current);
    };
  }, []);
  const allVars = useMemo(() => extractAllVariables(selectedTemplate), [selectedTemplate]);
  const headerMediaType = selectedTemplate?.header_type?.toLowerCase?.();
  const hasMediaHeader = MEDIA_HEADER_TYPES.includes(headerMediaType);
  const hasAnyVariables = allVars.body.length > 0 || allVars.header.length > 0 || allVars.buttons.length > 0;
  const allVariablesFilled = useMemo(() => {
    if (!hasAnyVariables) return true;
    const required = [...allVars.header.map(v => `header_${v}`), ...allVars.body.map(v => `body_${v}`), ...allVars.buttons.flatMap(btn => btn.variables.map(v => `button_${btn.index}_${v}`))];
    return required.every(key => {
      const config = variableConfigs[key];
      if (!config) return false;
      if (key === 'header_MEDIA_LINK') {
        if (config.source === 'upload') return Boolean(config.file);
        if (config.source === 'static') return /^https?:\/\//i.test(config.value || '');
        if (config.source === 'contact') return !!config.field;
        return false;
      }
      if (config.source === 'static') return config.value?.trim();
      if (config.source === 'contact') return !!config.field;
      return false;
    });
  }, [allVars, hasAnyVariables, variableConfigs]);
  const uniqueLabels = useMemo(() => getBroadcastContactLabels(contacts), [contacts]);
  const filteredContacts = useMemo(
    () => filterBroadcastContacts(contacts, contactSearch, labelFilter),
    [contacts, contactSearch, labelFilter]
  );
  const { manualRecipients, uniqueRecipients } = useMemo(
    () => buildBroadcastRecipients(contacts, selectedContactIds, recipientsText),
    [contacts, recipientsText, selectedContactIds]
  );
  const canProceedStep0 = selectedTemplate && (!hasAnyVariables || allVariablesFilled);
  const canProceedStep1 = uniqueRecipients.length > 0 && uniqueRecipients.length <= 100;
  useEffect(() => {
    const load = async () => {
      try {
        setContactsLoading(true);
        const data = await api.getPortalContacts();
        setContacts(data.contacts || data || []);
      } catch (_) {
        setContacts([]);
      } finally {
        setContactsLoading(false);
      }
    };
    load();
  }, []);
  useEffect(() => {
    const newConfigs = {};
    allVars.header.forEach(v => {
      newConfigs[`header_${v}`] = v === 'MEDIA_LINK' ? {
        source: 'upload',
        value: '',
        file: null,
        field: '',
        fallback: ''
      } : {
        source: 'static',
        value: '',
        field: '',
        fallback: ''
      };
    });
    allVars.body.forEach(v => {
      newConfigs[`body_${v}`] = {
        source: 'static',
        value: '',
        field: '',
        fallback: ''
      };
    });
    allVars.buttons.forEach(btn => {
      btn.variables.forEach(v => {
        newConfigs[`button_${btn.index}_${v}`] = {
          source: 'static',
          value: '',
          field: '',
          fallback: ''
        };
      });
    });
    setVariableConfigs(newConfigs);
  }, [allVars]);
  const handleToggleContact = contactId => {
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      if (next.has(contactId)) next.delete(contactId);else next.add(contactId);
      return next;
    });
  };
  const handleSelectAll = () => {
    const ids = filteredContacts.map(c => c.id);
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      ids.forEach(id => next.add(id));
      return next;
    });
  };
  const handleDeselectAll = () => {
    const ids = new Set(filteredContacts.map(c => c.id));
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      ids.forEach(id => next.delete(id));
      return next;
    });
  };
  const handleSelectByLabel = label => {
    const ids = contacts.filter(c => c.label === label).map(c => c.id);
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      ids.forEach(id => next.add(id));
      return next;
    });
  };
  const allFilteredSelected = filteredContacts.length > 0 && filteredContacts.every(c => selectedContactIds.has(c.id));
  const handleConfigChange = (varKey, key, value) => {
    setVariableConfigs(prev => ({
      ...prev,
      [varKey]: {
        ...prev[varKey],
        [key]: value
      }
    }));
  };
  const buildHeaderMediaParameter = async config => {
    if (config.source === 'upload') {
      const uploaded = await api.uploadPortalMediaToMeta(config.file, selectedPhoneNumberId);
      const media = {
        id: uploaded.id
      };
      if (headerMediaType === 'document' && uploaded.filename) media.filename = uploaded.filename;
      return {
        type: headerMediaType,
        [headerMediaType]: media
      };
    }
    const media = {
      link: config.value?.trim() || ''
    };
    if (headerMediaType === 'document') media.filename = selectedTemplate?.name ? `${selectedTemplate.name}.pdf` : undefined;
    return {
      type: headerMediaType,
      [headerMediaType]: media
    };
  };
  const buildPayload = async () => {
    const hasContactSource = Object.values(variableConfigs).some(c => c?.source === 'contact');
    const payload = {
      recipients: uniqueRecipients,
      meta_template_id: selectedTemplate.id,
      template_name: selectedTemplate.name,
      template_language: selectedTemplate.language,
    };
    const staticComponents = [];
    if (hasMediaHeader) {
      const mediaConfig = variableConfigs.header_MEDIA_LINK;
      if (mediaConfig?.source === 'contact') {
        payload.variable_mapping = [...(payload.variable_mapping || []), {
          source: 'contact',
          field: mediaConfig.field,
          fallback: mediaConfig.fallback || '',
          section: 'header',
          index: 'MEDIA_LINK',
          media_type: headerMediaType,
          media_source: 'contact_url'
        }];
      } else if (mediaConfig) {
        staticComponents.push({
          type: 'header',
          parameters: [await buildHeaderMediaParameter(mediaConfig)]
        });
      }
    }
    if (hasAnyVariables) {
      if (hasContactSource) {
        payload.variable_mapping = [...(payload.variable_mapping || []), ...allVars.header.filter(v => v !== 'MEDIA_LINK').map(v => {
          const config = variableConfigs[`header_${v}`];
          if (config?.source === 'contact') {
            return {
              source: 'contact',
              field: config.field,
              fallback: config.fallback || '',
              section: 'header',
              index: v
            };
          }
          return {
            source: 'static',
            value: config?.value || '',
            section: 'header',
            index: v
          };
        }), ...allVars.body.map(v => {
          const config = variableConfigs[`body_${v}`];
          if (config?.source === 'contact') {
            return {
              source: 'contact',
              field: config.field,
              fallback: config.fallback || '',
              section: 'body',
              index: v
            };
          }
          return {
            source: 'static',
            value: config?.value || '',
            section: 'body',
            index: v
          };
        }), ...allVars.buttons.flatMap(btn => btn.variables.map(v => {
          const config = variableConfigs[`button_${btn.index}_${v}`];
          if (config?.source === 'contact') {
            return {
              source: 'contact',
              field: config.field,
              fallback: config.fallback || '',
              section: 'button',
              btn_index: btn.index,
              index: v
            };
          }
          return {
            source: 'static',
            value: config?.value || '',
            section: 'button',
            btn_index: btn.index,
            index: v
          };
        }))];
      } else {
        const components = [...staticComponents];
        if (allVars.header.filter(v => v !== 'MEDIA_LINK').length > 0) {
          components.push({
            type: 'header',
            parameters: allVars.header.filter(v => v !== 'MEDIA_LINK').map(v => ({
              type: 'text',
              text: variableConfigs[`header_${v}`]?.value || ''
            }))
          });
        }
        if (allVars.body.length > 0) {
          components.push({
            type: 'body',
            parameters: allVars.body.map(v => ({
              type: 'text',
              text: variableConfigs[`body_${v}`]?.value || ''
            }))
          });
        }
        allVars.buttons.forEach(btn => {
          components.push({
            type: 'button',
            sub_type: 'url',
            index: btn.index,
            parameters: btn.variables.map(v => ({
              type: 'text',
              text: variableConfigs[`button_${btn.index}_${v}`]?.value || ''
            }))
          });
        });
        if (components.length > 0) {
          payload.template_params = components;
        }
      }
      if (hasContactSource && staticComponents.length > 0) {
        payload.template_params = staticComponents;
      }
    } else if (staticComponents.length > 0) {
      payload.template_params = staticComponents;
    }
    return payload;
  };
  const handleSend = async () => {
    const isCurrent = () => mounted.current && api.isCurrentWhatsAppSender(selectedPhoneNumberId);
    if (sending || !canProceedStep0 || !canProceedStep1 || !isCurrent()) return;
    try {
      setSending(true);
      setError(null);
      setResults(null);
      setProgressPct(0);
      const payload = await buildPayload();
      if (!isCurrent()) return;
      const data = await api.portalBroadcast(payload, selectedPhoneNumberId);
      if (!isCurrent()) return;
      if (data.job_id) {
        pollJobStatus(data.job_id);
      } else {
        setResults(data);
        setActiveStep(3);
        setSending(false);
      }
    } catch (err) {
      if (!isCurrent()) return;
      setError(err.message);
      setSending(false);
    }
  };
  const pollJobStatus = id => {
    const interval = window.setInterval(async () => {
      try {
        const job = await api.getPortalBroadcastJob(id);
        if (!mounted.current || jobPoll.current !== interval) return;
        setProgressPct(job.progress_pct || 0);
        if (job.status === 'completed') {
          window.clearInterval(interval);
          jobPoll.current = null;
          const parsedResults = job.results ? typeof job.results === 'string' ? JSON.parse(job.results) : job.results : [];
          setResults({
            total: job.total_recipients,
            sent: job.sent_count,
            failed: job.failed_count,
            results: parsedResults
          });
          setActiveStep(3);
          setSending(false);
        } else if (job.status === 'failed') {
          window.clearInterval(interval);
          jobPoll.current = null;
          setError(job.error || tx("auto.k_e5ac673f50a7"));
          setSending(false);
        }
      } catch {

        // Continue polling on transient errors
      }
    }, 1500);
    jobPoll.current = interval;
  };
  const handleReset = () => {
    setActiveStep(0);
    setSelectedTemplateId('');
    setRecipientsText('');
    setResults(null);
    setError(null);
    setVariableConfigs({});
    setSelectedContactIds(new Set());
    setContactSearch('');
    setLabelFilter('');
    setProgressPct(0);
  };
  const steps = [tx("auto.k_3975a5ce4681"), tx("auto.k_5cadd95cd0c6"), tx("auto.k_7f4f8c12c9c6"), tx("auto.k_4b4f3b3d2948")];
  const renderVariableInput = (varKey, label) => {
    const config = variableConfigs[varKey] || {
      source: 'static',
      value: '',
      field: '',
      fallback: ''
    };
    if (varKey === 'header_MEDIA_LINK') {
      return <Card key={varKey} variant="outlined" sx={{
        mb: 2,
        p: 2
      }}>
                    <Box sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          mb: 1.5
        }}>
                        <Chip label={tx("auto.k_ce4f7438a89f", {
            value1: getBroadcastMediaLabels()[headerMediaType] || tx("auto.k_e68d8fac0b6f")
          })} size="small" color="secondary" />
                        <ToggleButtonGroup value={config.source} exclusive onChange={(_, val) => val && handleConfigChange(varKey, 'source', val)} size="small">
                            <ToggleButton value="upload">
                                <Box sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5
              }}><AttachFileIcon fontSize="small" /><span>{tx("auto.k_94d3b7396486")}</span></Box>
                            </ToggleButton>
                            <ToggleButton value="static">
                                <Box sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5
              }}><StaticIcon fontSize="small" /><span>{tx("auto.k_94f0482663cf")}</span></Box>
                            </ToggleButton>
                            <ToggleButton value="contact">
                                <Box sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5
              }}><ContactIcon fontSize="small" /><span>{tx("auto.k_67719bfce04d")}</span></Box>
                            </ToggleButton>
                        </ToggleButtonGroup>
                    </Box>

                    {config.source === 'upload' && <Button variant="outlined" component="label" role={undefined} startIcon={<AttachFileIcon />} fullWidth color={config.file ? 'success' : 'primary'} sx={{
          justifyContent: 'flex-start',
          textTransform: 'none'
        }}>

                            <Box sx={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}>
                                {config.file?.name || tx("auto.k_0e55291e5349", {
              value1: getBroadcastMediaLabels()[headerMediaType] || tx("auto.k_ae56c3a546e8")
            })}
                            </Box>
                            <input type="file" hidden accept={MEDIA_ACCEPT[headerMediaType] || '*/*'} onChange={e => handleConfigChange(varKey, 'file', e.target.files?.[0] || null)} />

                        </Button>}

                    {config.source === 'static' && <TextField label={tx("auto.k_8bdf1b0ed3e1", {
          value1: getBroadcastMediaLabels()[headerMediaType] || tx("auto.k_b9755ec895c4")
        })} value={config.value} onChange={e => handleConfigChange(varKey, 'value', e.target.value)} fullWidth size="small" required error={Boolean(config.value) && !/^https?:\/\//i.test(config.value)} helperText={tx("auto.k_18c735391bf9")} />}

                    {config.source === 'contact' && <Box sx={{
          display: 'flex',
          gap: 2
        }}>
                            <FormControl size="small" sx={{
            flex: 1
          }}>
                                <InputLabel>{tx("auto.k_a63d4f7fb41e")}</InputLabel>
                                <Select value={config.field} label={tx("auto.k_a63d4f7fb41e")} onChange={e => handleConfigChange(varKey, 'field', e.target.value)}>
                                    {getBroadcastContactFields().map(f => <MenuItem key={f.value} value={f.value}>{f.icon} {f.label}</MenuItem>)}
                                </Select>
                            </FormControl>
                            <TextField label={tx("auto.k_f473cee84052")} value={config.fallback} onChange={e => handleConfigChange(varKey, 'fallback', e.target.value)} size="small" sx={{
            flex: 1
          }} helperText={tx("auto.k_8caeb8e89d11")} />
                        </Box>}
                </Card>;
    }
    return <Card key={varKey} variant="outlined" sx={{
      mb: 2,
      p: 2
    }}>
                <Box sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        mb: 1.5
      }}>
                    <Chip label={label} size="small" color="secondary" />
                    <ToggleButtonGroup value={config.source} exclusive onChange={(_, val) => val && handleConfigChange(varKey, 'source', val)} size="small">
                        <ToggleButton value="static">
                            <Tooltip title={tx("auto.k_e309b1c5b723")}>
                                <Box sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5
              }}><StaticIcon fontSize="small" /><span>{tx("auto.k_bf448471f8b5")}</span></Box>
                            </Tooltip>
                        </ToggleButton>
                        <ToggleButton value="contact">
                            <Tooltip title={tx("auto.k_9e000a8ce423")}>
                                <Box sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5
              }}><ContactIcon fontSize="small" /><span>{tx("auto.k_5d3f93aa219c")}</span></Box>
                            </Tooltip>
                        </ToggleButton>
                    </ToggleButtonGroup>
                </Box>
                {config.source === 'static' ? <TextField label={tx("auto.k_9276fd636419", {
        value1: label
      })} value={config.value} onChange={e => handleConfigChange(varKey, 'value', e.target.value)} fullWidth size="small" required error={!config.value?.trim()} /> : <Box sx={{
        display: 'flex',
        gap: 2
      }}>
                        <FormControl size="small" sx={{
          flex: 1
        }}>
                            <InputLabel>{tx("auto.k_0f05187d2257")}</InputLabel>
                            <Select value={config.field} label={tx("auto.k_0f05187d2257")} onChange={e => handleConfigChange(varKey, 'field', e.target.value)}>
                                {getBroadcastContactFields().map(f => <MenuItem key={f.value} value={f.value}>{f.icon} {f.label}</MenuItem>)}
                            </Select>
                        </FormControl>
                        <TextField label={tx("auto.k_b895ad8558e1")} value={config.fallback} onChange={e => handleConfigChange(varKey, 'fallback', e.target.value)} size="small" sx={{
          flex: 1
        }} helperText={tx("auto.k_12fe750259e6")} />
                    </Box>}
            </Card>;
  };
  return <Box sx={{
    p: {
      xs: 1.5,
      md: 3
    }
  }}>
            <Box sx={{
      mb: 4
    }}>
                <Typography variant="h4" component="h1" fontWeight={700} gutterBottom sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1
      }}>
                    <CampaignIcon fontSize="large" color="secondary" />{tx("auto.k_0bf69f9a30fb")}

        </Typography>
                <Typography variant="body2" color="text.secondary">{tx("auto.k_385f1aac58e6")}

        </Typography>
            </Box>

            <Paper sx={{
      p: 3,
      mb: 3
    }}>
                <Stepper activeStep={activeStep} alternativeLabel>
                    {steps.map(label => <Step key={label}><StepLabel>{label}</StepLabel></Step>)}
                </Stepper>
            </Paper>

            {error && <Alert severity="error" sx={{
      mb: 3
    }} onClose={() => setError(null)}>{error}</Alert>}

            {/* ========== Step 0: Select template & variables ========== */}
            {activeStep === 0 && <Paper sx={{
      p: 3
    }}>
                    <Typography variant="h6" component="h2" fontWeight={600} gutterBottom>{tx("auto.k_3975a5ce4681")}</Typography>
                    <Box sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        mt: 2
      }}>
                        <ApprovedTemplateNotice catalog={templateCatalog} />
                        {templates.length > 0 && <FormControl fullWidth>
                            <InputLabel>{tx("auto.k_4f4ec9f764bd")}</InputLabel>
                            <Select value={selectedTemplate?.id || ''} label={tx("auto.k_4f4ec9f764bd")} onChange={e => setSelectedTemplateId(e.target.value)}>
                                {templates.map(template => <MenuItem key={template.id} value={template.id}>{template.name} ({template.language})</MenuItem>)}
                            </Select>
                        </FormControl>}

                        {selectedTemplate && <Card variant="outlined">
                                <CardContent>
                                    <Typography variant="subtitle2" color="text.secondary" gutterBottom>{tx("auto.k_7aa6f6121247")}</Typography>
                                    {selectedTemplate.header_type === 'text' && selectedTemplate.header_content && <Typography variant="body2" sx={{
              fontWeight: 600,
              mb: 1,
              direction: 'auto'
            }}>
                                            {selectedTemplate.header_content}
                                        </Typography>}
                                    <Typography variant="body1" sx={{
              whiteSpace: 'pre-wrap',
              bgcolor: 'grey.50',
              p: 2,
              borderRadius: 1,
              direction: 'auto'
            }}>
                                        {selectedTemplate.body || tx("auto.k_614dbf701024")}
                                    </Typography>
                                    {selectedTemplate.footer && <Typography variant="caption" color="text.secondary" sx={{
              mt: 1,
              display: 'block'
            }}>
                                            {selectedTemplate.footer}
                                        </Typography>}
                                </CardContent>
                            </Card>}

                        {hasAnyVariables && <Box>
                                <Alert severity="info" sx={{
            mb: 2
          }}>{tx("auto.k_b06fcdd5d530")}

            </Alert>
                                {allVars.header.length > 0 && <Box sx={{
            mb: 2
          }}>
                                        <Typography variant="subtitle2" color="text.secondary" sx={{
              mb: 1
            }}>{tx("auto.k_8fce03c0482d")}</Typography>
                                        {allVars.header.map(v => renderVariableInput(`header_${v}`, tx("auto.k_f3b8405ca275", {
              value1: v
            })))}
                                    </Box>}
                                {allVars.body.length > 0 && <Box sx={{
            mb: 2
          }}>
                                        <Typography variant="subtitle2" color="text.secondary" sx={{
              mb: 1
            }}>{tx("auto.k_5eeab3def952")}</Typography>
                                        {allVars.body.map(v => renderVariableInput(`body_${v}`, tx("auto.k_f82808c956d4", {
              value1: v
            })))}
                                    </Box>}
                                {allVars.buttons.length > 0 && <Box sx={{
            mb: 2
          }}>
                                        <Typography variant="subtitle2" color="text.secondary" sx={{
              mb: 1
            }}>{tx("auto.k_3bad6d496394")}</Typography>
                                        {allVars.buttons.map(btn => btn.variables.map(v => renderVariableInput(`button_${btn.index}_${v}`, tx("auto.k_7a68c543ae76", {
              value1: btn.text,
              value2: v
            }))))}
                                    </Box>}
                                <Card variant="outlined" sx={{
            bgcolor: '#e8f5e9'
          }}>
                                    <CardContent>
                                        <Typography variant="subtitle2" color="success.dark" gutterBottom>{tx("auto.k_336dfb8ff9b2")}</Typography>
                                        <Typography variant="body2" sx={{
                whiteSpace: 'pre-wrap',
                direction: 'auto'
              }}>{previewBroadcastBody(selectedTemplate?.body, variableConfigs, 'body')}</Typography>
                                        {Object.values(variableConfigs).some(c => c?.source === 'contact') && <Typography variant="caption" color="text.secondary" sx={{
                mt: 1,
                display: 'block'
              }}>{tx("auto.k_cee91a04c54c")}</Typography>}
                                    </CardContent>
                                </Card>
                            </Box>}

                    </Box>
                    <Box sx={{
        mt: 3,
        display: 'flex',
        justifyContent: 'flex-end'
      }}>
                        <Button variant="contained" color="secondary" disabled={!canProceedStep0} onClick={() => setActiveStep(1)}>{tx("auto.k_2fa619787bcb")}</Button>
                    </Box>
                </Paper>}

            {/* ========== Step 1: Select recipients ========== */}
            {activeStep === 1 && <BroadcastRecipientsStep
                accentColor="secondary"
                allFilteredSelected={allFilteredSelected}
                availableCredits={null}
                canProceed={canProceedStep1}
                contactSearch={contactSearch}
                contacts={contacts}
                contactsLoading={contactsLoading}
                emptyMessageKey="auto.k_0bb53a5444fb"
                filteredContacts={filteredContacts}
                labelFilter={labelFilter}
                manualHelpKey="auto.k_6b8e334f448e"
                manualRecipients={manualRecipients}
                maxRecipients={100}
                onBack={() => setActiveStep(0)}
                onContactSearchChange={setContactSearch}
                onDeselectAll={handleDeselectAll}
                onLabelFilterChange={setLabelFilter}
                onNext={() => setActiveStep(2)}
                onRecipientsTabChange={setRecipientsTab}
                onRecipientsTextChange={setRecipientsText}
                onSelectAll={handleSelectAll}
                onSelectByLabel={handleSelectByLabel}
                onToggleContact={handleToggleContact}
                overLimitMessageKey="auto.k_4f7d2ec7bfef"
                recipientsTab={recipientsTab}
                recipientsText={recipientsText}
                selectedContactIds={selectedContactIds}
                uniqueLabels={uniqueLabels}
                uniqueRecipients={uniqueRecipients}
            />}

            {/* ========== Step 2: Review & Send ========== */}
            {activeStep === 2 && <Paper sx={{
      p: 3
    }}>
                    <Typography variant="h6" component="h2" fontWeight={600} gutterBottom>{tx("auto.k_dc466ec07afb")}</Typography>
                    <Box sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        mt: 2
      }}>
                        <Box sx={{
          display: 'flex',
          gap: 3,
          flexWrap: 'wrap'
        }}>
                            <Card variant="outlined" sx={{
            flex: 1,
            minWidth: 200
          }}>
                                <CardContent>
                                    <Typography variant="caption" color="text.secondary">{tx("auto.k_4f4ec9f764bd")}</Typography>
                                    <Typography variant="h6">{selectedTemplate?.name} ({selectedTemplate?.language})</Typography>
                                </CardContent>
                            </Card>
                            <Card variant="outlined" sx={{
            flex: 1,
            minWidth: 200
          }}>
                                <CardContent>
                                    <Typography variant="caption" color="text.secondary">{tx("auto.k_38ee0acbedd8")}</Typography>
                                    <Typography variant="h6">{uniqueRecipients.length}</Typography>
                                </CardContent>
                            </Card>
                        </Box>

                        {selectedTemplate && <Card variant="outlined">
                                <CardContent>
                                    <Typography variant="subtitle2" color="text.secondary" gutterBottom>{tx("auto.k_bf04bed9b3fa")}</Typography>
                                    <Typography variant="body2" sx={{
              whiteSpace: 'pre-wrap',
              bgcolor: '#f0f4f0',
              p: 1.5,
              borderRadius: 1,
              direction: 'auto'
            }}>
                                        {previewBroadcastBody(selectedTemplate.body, variableConfigs, 'body')}
                                    </Typography>
                                </CardContent>
                            </Card>}

                        {hasAnyVariables && <Box>
                                <Typography variant="body2" color="text.secondary" gutterBottom>{tx("auto.k_243df943fddd")}</Typography>
                                <Box sx={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 1
          }}>
                                    {allVars.header.map(v => {
              const config = variableConfigs[`header_${v}`];
              const label = v === 'MEDIA_LINK' ? config?.source === 'upload' ? config?.file?.name || tx("auto.k_ae56c3a546e8") : config?.source === 'contact' ? getBroadcastContactFields().find(f => f.value === config.field)?.label || config.field : config?.value || '—' : config?.source === 'contact' ? getBroadcastContactFields().find(f => f.value === config.field)?.label || config.field : config?.value || '—';
              return <Chip key={`h${v}`} label={`${v === 'MEDIA_LINK' ? tx("auto.k_804354673912") : tx("auto.k_f3b8405ca275", {
                value1: v
              })} = ${label}`} size="small" color="secondary" variant="outlined" />;
            })}
                                    {allVars.body.map(v => {
              const config = variableConfigs[`body_${v}`];
              const label = config?.source === 'contact' ? getBroadcastContactFields().find(f => f.value === config.field)?.label || config.field : config?.value || '—';
              return <Chip key={`b${v}`} label={tx("auto.k_3d8840079f8b", {
                value1: v,
                value2: label
              })} size="small" color="primary" variant="outlined" icon={config?.source === 'contact' ? <ContactIcon /> : <StaticIcon />} />;
            })}
                                    {allVars.buttons.flatMap(btn => btn.variables.map(v => {
              const config = variableConfigs[`button_${btn.index}_${v}`];
              const label = config?.source === 'contact' ? getBroadcastContactFields().find(f => f.value === config.field)?.label || config.field : config?.value || '—';
              return <Chip key={`btn${btn.index}_${v}`} label={tx("auto.k_f45ba20f1295", {
                value1: v,
                value2: label
              })} size="small" color="default" variant="outlined" />;
            }))}
                                </Box>
                            </Box>}
                        <Divider />
                        <Alert severity="warning">{tx("auto.k_4cca7c5c29c5")}{uniqueRecipients.length}{tx("auto.k_050f8da34586")}</Alert>
                    </Box>

                    {sending && <Box sx={{
        mt: 3
      }}>
                            <LinearProgress aria-label={tx("auto.k_65e6177e70ae")} variant="determinate" value={progressPct} color="secondary" sx={{
          height: 8,
          borderRadius: 4
        }} />
                            <Typography variant="body2" color="text.secondary" sx={{
          mt: 1,
          textAlign: 'center'
        }}>
                                {progressPct > 0 ? tx("auto.k_48db4b19ef44", {
            value1: progressPct
          }) : tx("auto.k_65e6177e70ae")}
                            </Typography>
                        </Box>}

                    <Box sx={{
        mt: 3,
        display: 'flex',
        justifyContent: 'space-between'
      }}>
                        <Button onClick={() => setActiveStep(1)} disabled={sending}>{tx("auto.k_f533ebab64f4")}</Button>
                        <Button variant="contained" color="success" startIcon={sending ? <CircularProgress size={20} color="inherit" /> : <SendIcon />} onClick={handleSend} disabled={sending || !canProceedStep0 || !canProceedStep1} size="large">
                            {sending ? tx("auto.k_b303cc20c191") : tx("auto.k_c456680d98de", {
            value1: uniqueRecipients.length
          })}
                        </Button>
                    </Box>
                </Paper>}

            {/* ========== Step 3: Results ========== */}
            {activeStep === 3 && results && <Paper sx={{
      p: 3
    }}>
                    <Typography variant="h6" component="h2" fontWeight={600} gutterBottom>{tx("auto.k_1e7bc3076360")}
          {results.sent}{tx("auto.k_2eb748dcb5b1")}{results.failed > 0 ? tx("auto.k_5055aa295fb0", {
          value1: results.failed
        }) : ''}
                    </Typography>
                    <Box sx={{
        display: 'flex',
        gap: 3,
        mb: 3,
        flexWrap: 'wrap'
      }}>
                        <Card variant="outlined" sx={{
          flex: 1,
          minWidth: 150
        }}>
                            <CardContent sx={{
            textAlign: 'center'
          }}>
                                <Typography variant="h3" fontWeight={700}>{results.total}</Typography>
                                <Typography variant="body2" color="text.secondary">{tx("auto.k_a0b6607217fc")}</Typography>
                            </CardContent>
                        </Card>
                        <Card variant="outlined" sx={{
          flex: 1,
          minWidth: 150
        }}>
                            <CardContent sx={{
            textAlign: 'center'
          }}>
                                <Typography variant="h3" fontWeight={700} color="success.main">{results.sent}</Typography>
                                <Typography variant="body2" color="text.secondary">{tx("auto.k_2eb748dcb5b1")}</Typography>
                            </CardContent>
                        </Card>
                        <Card variant="outlined" sx={{
          flex: 1,
          minWidth: 150
        }}>
                            <CardContent sx={{
            textAlign: 'center'
          }}>
                                <Typography variant="h3" fontWeight={700} color="error.main">{results.failed}</Typography>
                                <Typography variant="body2" color="text.secondary">{tx("auto.k_9fa00bdb7453")}</Typography>
                            </CardContent>
                        </Card>
                    </Box>

                    {results.results?.length > 0 && <TableContainer sx={{
        maxHeight: 400
      }}>
                            <Table stickyHeader size="small">
                                <TableHead>
                                    <TableRow>
                                        <TableCell>{tx("auto.k_5fdb14e93b82")}</TableCell>
                                        <TableCell>{tx("auto.k_d6370401145d")}</TableCell>
                                        <TableCell>{tx("auto.k_b2959a3376cc")}</TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {results.results.map((r, i) => <TableRow key={i}>
                                            <TableCell sx={{
                fontFamily: 'monospace'
              }}>{r.recipient}</TableCell>
                                            <TableCell>
                                                <Chip icon={r.status === 'sent' ? <SuccessIcon /> : <ErrorIcon />} label={r.status === 'sent' ? tx("auto.k_2eb748dcb5b1") : tx("auto.k_9fa00bdb7453")} color={r.status === 'sent' ? 'success' : 'error'} size="small" />
                                            </TableCell>
                                            <TableCell>{r.message_id || r.error || '—'}</TableCell>
                                        </TableRow>)}
                                </TableBody>
                            </Table>
                        </TableContainer>}

                    <Box sx={{
        mt: 3,
        display: 'flex',
        justifyContent: 'center'
      }}>
                        <Button variant="contained" color="secondary" onClick={handleReset}>{tx("auto.k_db509c67de95")}</Button>
                    </Box>
                </Paper>}
        </Box>;
};
export default TenantBroadcast;
