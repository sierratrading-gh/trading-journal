import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAiModels } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { AiChatThread } from '../components/AiChatThread';
import { SelectMenu } from '../components/SelectMenu';

/**
 * Global "ask anything" assistant: a persisted chat over the whole journal. The
 * model answers via read-only tools (analytics/trades) — no scope context. A model
 * picker chooses which model answers.
 */
export function AssistantPage(): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const models = useAiModels(settings.aiConfigured);
  const [model, setModel] = useState<string | undefined>(undefined);

  const selectedModel = model ?? models.data?.defaultModel ?? '';
  const options = (models.data?.models ?? []).map((m) => ({
    value: m.id,
    label: m.label,
    badge: m.vision ? t('ai.model.vision') : t('ai.model.textOnly'),
    badgeTone: (m.vision ? 'status' : 'warning') as 'status' | 'warning',
  }));

  return (
    <div className="stack">
      <div className="page-header">
        <h1>{t('assistant.title')}</h1>
        <span className="muted">{t('assistant.subtitle')}</span>
        <div className="spacer" style={{ flex: 1 }} />
        {settings.aiConfigured && options.length > 1 && (
          <SelectMenu value={selectedModel} options={options} onChange={setModel} ariaLabel={t('ai.chooseModel')} />
        )}
      </div>

      <div className="card">
        <div className="card-body">
          {settings.aiConfigured ? (
            <AiChatThread
              scopeType="global"
              scopeKey="global"
              params={{}}
              model={selectedModel || undefined}
              showTitle={false}
              emptyText={t('assistant.empty')}
            />
          ) : (
            <p className="muted">{t('assistant.notConfigured')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
