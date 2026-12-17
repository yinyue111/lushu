import { Suspense, lazy, useState } from 'react';
import { getAdminToken, setAdminToken } from '../lib/legacyApi';
import { Button, Card, Field, Notice, Page, inputClass } from '../ui';

const OpsPage = lazy(() => import('../ops/OpsPage'));

// The pre-console ops tools (POI editor, moderation, CMS…) moved here from the user app. They still talk to
// the script-token endpoints; without a token, only the token card is shown (A3) — no red load errors.
export default function LegacyOpsPage() {
  const [token, setToken] = useState(() => getAdminToken());
  const [draft, setDraft] = useState(() => getAdminToken());

  function applyToken(event) {
    event?.preventDefault?.();
    const next = setAdminToken(draft);
    setToken(next);
  }

  if (!token) {
    return (
      <Page title="旧运维工具" description="旧版工具需单独填写脚本令牌。">
        <Card title="脚本令牌">
          <p className="mb-3 text-sm text-muted">令牌仅保存在当前页面内存中，刷新后清空。</p>
          <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={applyToken}>
            <Field label="脚本令牌">
              {(id) => (
                <input
                  id={id}
                  className={inputClass}
                  type="password"
                  autoComplete="off"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="X-Routebook-Admin-Token"
                />
              )}
            </Field>
            <Button variant="primary" type="submit" disabled={!String(draft).trim()}>
              进入旧面板
            </Button>
          </form>
        </Card>
      </Page>
    );
  }

  return (
    <Page title="旧运维工具" description="旧版工具需单独填写脚本令牌。">
      <Notice tone="warn">令牌仅保存在当前页面内存中，刷新后清空。</Notice>
      <Suspense fallback={<p className="text-sm text-muted">加载中…</p>}>
        <OpsPage />
      </Suspense>
    </Page>
  );
}
