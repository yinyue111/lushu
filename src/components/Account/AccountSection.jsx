import { useId, useState } from 'react';
import { Download, KeyRound, LogOut, Mail, MonitorSmartphone, ShieldCheck, Trash2 } from 'lucide-react';
import { Button } from '../ui/button';
import { inputClass } from '../ui/field';
import { Notice } from '../ui/notice';
import { cn } from '../ui/cn';
import { useAccount } from './AccountProvider';
import { changePassword, confirmChangeEmail, deleteAccount, exportAccount, regenerateRecoveryCodes, sendChangeEmailCode } from '../../lib/accountApi';
import { clearLocalProfileData } from '../../lib/profileData';
import { accountErrorText, EmailCodeField } from './LoginSheet';
import { isEmail, PASSWORD_HINT } from '../../lib/accountCopy';

/** Account block on the My page: login entry for guests, account controls once signed in. */
export function AccountSection() {
  const { account, openLogin, required, registration } = useAccount();
  if (!account) {
    return (
      <section className="rounded-panel border border-line bg-white p-5" aria-labelledby="account-guest-title">
        <h2 id="account-guest-title" className="text-lg font-extrabold">
          账号
        </h2>
        <p className="mt-1 text-sm text-muted">
          {required ? '没登录也能看路线、在本机走行程。导入攻略、生成路书、打卡和换设备同步，要先登录。' : '登录后，路书和行程跟着账号走，换手机也能接着用。'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" size="sm" onClick={() => openLogin('login')}>
            登录
          </Button>
          {registration !== 'closed' && (
            <Button variant="outline" size="sm" onClick={() => openLogin('register')}>
              注册账号
            </Button>
          )}
        </div>
      </section>
    );
  }
  return <SignedIn account={account} />;
}

function SignedIn({ account }) {
  const { logout, showRecoveryCodes, setAccount } = useAccount();
  const [panel, setPanel] = useState('');
  const [message, setMessage] = useState('');
  const toggle = (name) => {
    setMessage('');
    setPanel((current) => (current === name ? '' : name));
  };
  const download = async () => {
    setMessage('');
    try {
      const data = await exportAccount();
      const blob = new Blob([JSON.stringify(data.export, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: `lushu-account-export-${new Date().toISOString().slice(0, 10)}.json` });
      link.click();
      URL.revokeObjectURL(url);
      setMessage('已导出。文件里没有密码和恢复码。');
    } catch (error) {
      setMessage(accountErrorText(error));
    }
  };
  return (
    <section className="rounded-panel border border-line bg-white p-5" aria-labelledby="account-title">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="account-title" className="text-lg font-extrabold">
            账号
          </h2>
          {account.emailMasked && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-copy font-semibold break-all text-ink">
              {account.emailMasked}
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-xs font-bold',
                  account.emailVerified ? 'bg-success-soft text-success-ink' : 'bg-warn-soft text-warn-ink'
                )}
              >
                {account.emailVerified ? '已绑定' : '待确认'}
              </span>
            </p>
          )}
          {account.phoneMasked && <p className="num mt-0.5 text-copy font-semibold text-ink">{account.phoneMasked}</p>}
          <p className="mt-0.5 text-sm text-muted">
            还剩 {account.recoveryCodesLeft} 个恢复码
            {Number.isFinite(account.activeSessions) ? ` · ${account.activeSessions} 台设备在登录` : ''}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-success-soft px-2.5 py-1 text-xs font-bold text-success-ink">
          <ShieldCheck className="size-3.5" aria-hidden="true" /> 已登录
        </span>
      </div>
      {!account.emailVerified && (
        <Notice className="mt-3" tone="info" icon={Mail}>
          {account.emailMasked ? '你已经填了邮箱。点「验证邮箱」，以后就能用它登录和找回密码。' : '还没填写邮箱。点「添加邮箱」，以后就能用它登录和找回密码。'}
        </Notice>
      )}
      {account.recoveryCodesLeft <= 2 && (
        <Notice className="mt-3" tone="warn">
          恢复码只剩 {account.recoveryCodesLeft} 个了，建议重新生成一组备用。
        </Notice>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant={account.emailVerified ? 'outline' : 'primary'} aria-expanded={panel === 'email'} onClick={() => toggle('email')}>
          <Mail /> {account.emailVerified ? '换邮箱' : account.emailMasked ? '验证邮箱' : '添加邮箱'}
        </Button>
        <Button size="sm" variant="outline" aria-expanded={panel === 'password'} onClick={() => toggle('password')}>
          <KeyRound /> 改密码
        </Button>
        <Button size="sm" variant="outline" aria-expanded={panel === 'codes'} onClick={() => toggle('codes')}>
          <ShieldCheck /> 重新生成恢复码
        </Button>
        <Button size="sm" variant="outline" onClick={download}>
          <Download /> 导出资料
        </Button>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button size="sm" variant="outline" onClick={() => logout()}>
          <LogOut /> 退出登录
        </Button>
        <Button size="sm" variant="ghost" onClick={() => logout({ everywhere: true })}>
          <MonitorSmartphone /> 退出所有设备
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto text-danger" aria-expanded={panel === 'delete'} onClick={() => toggle('delete')}>
          <Trash2 /> 注销账号…
        </Button>
      </div>
      {panel === 'email' && (
        <EmailPanel
          account={account}
          onDone={(next, added) => {
            setAccount(next);
            setPanel('');
            setMessage(added ? '邮箱绑好了。以后可以用它登录和找回密码。' : '邮箱换好了。旧邮箱会收到一封通知。');
          }}
        />
      )}
      {panel === 'password' && (
        <PasswordPanel
          submitLabel="改密码"
          withNew
          note="改好后，其他设备会退出登录。"
          onSubmit={async (current, next) => {
            const data = await changePassword(current, next);
            setAccount(data.account);
            setPanel('');
            setMessage('密码改好了。其他设备已经退出登录。');
          }}
        />
      )}
      {panel === 'codes' && (
        <PasswordPanel
          submitLabel="生成新的恢复码"
          note="旧的恢复码会全部作废。"
          onSubmit={async (current) => {
            const data = await regenerateRecoveryCodes(current);
            setAccount(data.account);
            setPanel('');
            showRecoveryCodes(data.recoveryCodes);
          }}
        />
      )}
      {panel === 'delete' && (
        <PasswordPanel
          submitLabel="注销并删除"
          danger
          confirmPhrase="注销"
          note="会删除账号、路书、行程、打卡和照片，不能撤销。已经分享出去、被别人保存的副本不在删除范围内。运营备份中的副本最多保留 30 天，之后清除。"
          onSubmit={async (current) => {
            const deletedProfileId = account?.profileId;
            await deleteAccount(current);
            if (deletedProfileId) clearLocalProfileData(deletedProfileId);
            setPanel('');
            await logout({ accountDeleted: true });
          }}
        />
      )}
      <p role="status" aria-live="polite" className="text-sm font-semibold text-ink-2 [&:not(:empty)]:mt-3">
        {message}
      </p>
    </section>
  );
}

function PasswordPanel({ submitLabel, note, withNew = false, danger = false, confirmPhrase = '', onSubmit }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();
  const phraseUnmet = Boolean(confirmPhrase && confirmText.trim() !== confirmPhrase);
  const submit = async (event) => {
    event.preventDefault();
    if (phraseUnmet) return;
    setState({ busy: true, error: '' });
    try {
      await onSubmit(current, next);
      setState({ busy: false, error: '' });
    } catch (error) {
      setState({ busy: false, error: accountErrorText(error) });
    }
  };
  return (
    <form className="mt-4 grid gap-3 rounded-card bg-canvas p-4" onSubmit={submit}>
      <p className="text-sm text-ink-2">{note}</p>
      <label htmlFor={currentId} className="text-sm font-bold text-ink-2">
        当前密码
      </label>
      <input
        id={currentId}
        className={inputClass}
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={(event) => setCurrent(event.target.value)}
      />
      {withNew && (
        <>
          <label htmlFor={nextId} className="text-sm font-bold text-ink-2">
            新密码
          </label>
          <input
            id={nextId}
            className={inputClass}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(event) => setNext(event.target.value)}
            aria-describedby={`${nextId}-hint`}
          />
          <span id={`${nextId}-hint`} className="text-xs text-muted">
            {PASSWORD_HINT}
          </span>
        </>
      )}
      {confirmPhrase && (
        <>
          <label htmlFor={confirmId} className="text-sm font-bold text-ink-2">
            输入「{confirmPhrase}」确认删除
          </label>
          <input
            id={confirmId}
            className={inputClass}
            autoComplete="off"
            placeholder={confirmPhrase}
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
          />
        </>
      )}
      {state.error && (
        <Notice tone="danger" role="alert">
          {state.error}
        </Notice>
      )}
      <Button
        type="submit"
        size="sm"
        variant={danger ? 'danger' : 'dark'}
        className={cn('justify-self-start')}
        disabled={state.busy || !current || phraseUnmet}
      >
        {submitLabel}
      </Button>
    </form>
  );
}

/** Add, verify or change the account email: password + code sent to the new address. */
function EmailPanel({ account, onDone }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const emailId = useId();
  const passwordId = useId();
  const adding = !account.emailVerified;
  const send = async () => {
    if (!isEmail(email)) throw Object.assign(new Error('邮箱格式不对，检查一下'), { status: 400, code: 'EMAIL_INVALID' });
    if (!password) throw Object.assign(new Error('先填当前密码'), { status: 400, code: 'PASSWORD_REQUIRED' });
    const data = await sendChangeEmailCode(email.trim(), password);
    setSentTo(data.emailMasked || email.trim());
  };
  const submit = async (event) => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    try {
      const data = await confirmChangeEmail(email.trim(), code);
      setState({ busy: false, error: '' });
      onDone(data.account, adding);
    } catch (error) {
      setState({ busy: false, error: accountErrorText(error) });
    }
  };
  return (
    <form className="mt-4 grid gap-3 rounded-card bg-canvas p-4" onSubmit={submit} noValidate>
      <p className="text-sm text-ink-2">
        {adding
          ? account.emailMasked
            ? `请完整填写 ${account.emailMasked}，我们会把验证码发到这个邮箱。`
            : '填一个常用邮箱，我们发个验证码确认是你的。'
          : `现在的邮箱是 ${account.emailMasked}。换成新邮箱后，旧邮箱会收到一封通知。`}
      </p>
      <label htmlFor={emailId} className="text-sm font-bold text-ink-2">
        {adding ? '邮箱' : '新邮箱'}
      </label>
      <input
        id={emailId}
        className={inputClass}
        type="email"
        inputMode="email"
        autoComplete="email"
        maxLength={254}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <label htmlFor={passwordId} className="text-sm font-bold text-ink-2">
        当前密码
      </label>
      <input
        id={passwordId}
        className={inputClass}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <EmailCodeField value={code} onChange={setCode} onSend={send} canSend={Boolean(email.trim() && password)} sentTo={sentTo} />
      {state.error && (
        <Notice tone="danger" role="alert">
          {state.error}
        </Notice>
      )}
      <Button type="submit" size="sm" variant="dark" className="justify-self-start" disabled={state.busy || code.length !== 6}>
        {adding ? (account.emailMasked ? '验证邮箱' : '绑定邮箱') : '换成新邮箱'}
      </Button>
    </form>
  );
}
