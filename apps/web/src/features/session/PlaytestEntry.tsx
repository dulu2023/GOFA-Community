import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import type { PlayerSpecies } from "@gofa/content/planet-base-rules";
import { ApiError, type ApiClient } from "../../api/client.js";

export type PlaytestPlayer = {
  id: string;
  name: string;
  species: PlayerSpecies;
  scanLevel?: number;
  credits?: number;
  experienceProgressPpm?: number;
  totalXpUnits?: number;
  commanderLevel?: number;
  unspentCommanderPoints?: number;
  commanderSeasonId?: string;
};

export type PlaytestSession = {
  player: PlaytestPlayer;
  passwordConfigured?: boolean;
  recoveryVersion?: number;
  recoveryAcknowledgedVersion?: number;
  recoverySetupRequired?: boolean;
};

type PlaytestEntryProps = {
  client: Pick<ApiClient, "authenticate" | "query">;
  initialSetup?: PlaytestSession;
  onFlowStarted(): void;
  onFlowReset(): void;
  onAuthenticated(session: PlaytestSession): Promise<void> | void;
  onSwitchAccount?(): Promise<void> | void;
};

type EntryMode = "login" | "register" | "recover";

type IssuedBackup = {
  session: PlaytestSession;
  recoveryCode: string;
};

const SPECIES = [
  { value: "terran", label: "地球人" },
  { value: "nivelian", label: "尼维利安人" },
  { value: "vossk", label: "沃斯克人" }
] as const;

function isPlaytestSession(value: unknown): value is PlaytestSession {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PlaytestSession>;
  return Boolean(candidate.player)
    && typeof candidate.player?.id === "string"
    && typeof candidate.player?.name === "string"
    && (candidate.player?.species === "terran"
      || candidate.player?.species === "nivelian"
      || candidate.player?.species === "vossk");
}

function isRegistration(value: unknown): value is {
  session: PlaytestSession;
  recoveryCode: string;
  recoveryVersion: number;
} {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return isPlaytestSession(candidate.session)
    && typeof candidate.recoveryCode === "string"
    && candidate.recoveryCode.length > 0
    && Number.isInteger(candidate.recoveryVersion);
}

function isRotation(value: unknown): value is { recoveryCode: string; recoveryVersion: number } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.recoveryCode === "string"
    && candidate.recoveryCode.length > 0
    && Number.isInteger(candidate.recoveryVersion);
}

function errorCopy(cause: unknown, mode: EntryMode | "setup"): string {
  if (cause instanceof ApiError) {
    if (cause.code === "AUTHENTICATION_FAILED") return "账号名或密码不正确。";
    if (cause.code === "AUTHENTICATION_RATE_LIMITED") return "登录尝试过于频繁，请稍后再试。";
    if (cause.code === "ORIGIN_REJECTED") return "当前访问地址未获服务器授权，请检查公网地址配置。";
    if (cause.code === "COMMANDER_NAME_TAKEN") return "这个指挥官名称已被使用，请换一个。";
    if (cause.code === "PLAYTEST_FULL") return "当前试玩名额已满，暂时无法注册新账号。";
    if (cause.code === "RECOVERY_FAILED") return "恢复码无效或已经使用，请检查后重试。";
    if (cause.code === "RECOVERY_RATE_LIMITED") return "找回尝试过于频繁，请稍后再试。";
    if (cause.code === "PASSWORD_SETUP_FAILED") return "新密码设置失败，请重新验证恢复码。";
    if (cause.status === 0 || cause.status >= 500) return "无法连接服务器，请稍后重试。";
  }
  if (cause instanceof TypeError) return "无法连接服务器，请稍后重试。";
  if (mode === "login") return "暂时无法登录，请稍后重试。";
  if (mode === "register") return "暂时无法注册账号，请稍后重试。";
  if (mode === "recover") return "暂时无法找回账号，请稍后重试。";
  return "暂时无法设置新密码，请稍后重试。";
}

export function PlaytestEntry({
  client,
  initialSetup,
  onFlowStarted,
  onFlowReset,
  onAuthenticated,
  onSwitchAccount
}: PlaytestEntryProps) {
  const [mode, setMode] = useState<EntryMode>("login");
  const [commanderName, setCommanderName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [species, setSpecies] = useState<(typeof SPECIES)[number]["value"]>("terran");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [setupSession, setSetupSession] = useState<PlaytestSession | null>(initialSetup ?? null);
  const [issuedBackup, setIssuedBackup] = useState<IssuedBackup | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const flowStarted = useRef(false);

  const markFlowStarted = () => {
    if (flowStarted.current) return;
    flowStarted.current = true;
    onFlowStarted();
  };

  const resetFailedFlow = () => {
    flowStarted.current = false;
    onFlowReset();
  };

  const switchMode = (next: EntryMode) => {
    if (pending) return;
    setMode(next);
    setPassword("");
    setConfirmPassword("");
    setError("");
  };

  const validatePasswordPair = (): string | null => {
    if (password.length < 12 || password.length > 128) return "密码需要包含 12 至 128 个字符。";
    if (password !== confirmPassword) return "两次输入的密码不一致。";
    return null;
  };

  const submitLogin = async (event: FormEvent) => {
    event.preventDefault();
    if (!commanderName.trim() || !password) {
      setError("请输入指挥官名称和密码。");
      return;
    }
    setPending(true);
    setError("");
    markFlowStarted();
    try {
      const session = await client.authenticate<unknown>("/api/auth/login", {
        commanderName: commanderName.trim(),
        password
      });
      if (!isPlaytestSession(session)) throw new Error("Invalid login response");
      await onAuthenticated(session);
    } catch (cause) {
      setError(errorCopy(cause, "login"));
      resetFailedFlow();
    } finally {
      setPending(false);
    }
  };

  const submitRegistration = async (event: FormEvent) => {
    event.preventDefault();
    if (!commanderName.trim()) {
      setError("请输入指挥官名称。");
      return;
    }
    const validation = validatePasswordPair();
    if (validation) {
      setError(validation);
      return;
    }
    setPending(true);
    setError("");
    markFlowStarted();
    try {
      const result = await client.authenticate<unknown>("/api/auth/register", {
        commanderName: commanderName.trim(),
        password,
        species
      });
      if (!isRegistration(result)) throw new Error("Invalid registration response");
      setIssuedBackup({ session: result.session, recoveryCode: result.recoveryCode });
      setCopied(false);
    } catch (cause) {
      setError(errorCopy(cause, "register"));
      resetFailedFlow();
    } finally {
      setPending(false);
    }
  };

  const submitRecovery = async (event: FormEvent) => {
    event.preventDefault();
    const code = recoveryCode.trim();
    if (!code) {
      setError("请输入恢复码。");
      return;
    }
    setPending(true);
    setError("");
    markFlowStarted();
    try {
      await client.authenticate("/api/auth/grant", { purpose: "recovery" });
      await client.authenticate("/api/recovery/start", { recoveryCode: code });
      const session = await client.authenticate<unknown>("/api/recovery/complete");
      if (!isPlaytestSession(session)) throw new Error("Invalid recovery response");
      setRecoveryCode("");
      setPassword("");
      setConfirmPassword("");
      setSetupSession(session);
    } catch (cause) {
      setError(errorCopy(cause, "recover"));
      resetFailedFlow();
    } finally {
      setPending(false);
    }
  };

  const submitPasswordSetup = async (event: FormEvent) => {
    event.preventDefault();
    if (!setupSession) return;
    if (!setupSession.passwordConfigured) {
      const validation = validatePasswordPair();
      if (validation) {
        setError(validation);
        return;
      }
    }
    setPending(true);
    setError("");
    markFlowStarted();
    let passwordConfigured = setupSession.passwordConfigured === true;
    try {
      let session = setupSession;
      if (!passwordConfigured) {
        const configured = await client.authenticate<unknown>("/api/auth/password", { password });
        if (!isPlaytestSession(configured)) throw new Error("Invalid password setup response");
        session = configured;
        passwordConfigured = true;
        setSetupSession(configured);
      }
      const expectedRecoveryVersion = Number.isInteger(session.recoveryVersion)
        ? session.recoveryVersion!
        : 0;
      const rotation = await client.authenticate<unknown>("/api/recovery/rotate", {
        expectedRecoveryVersion
      });
      if (!isRotation(rotation)) throw new Error("Invalid recovery rotation response");
      setIssuedBackup({ session, recoveryCode: rotation.recoveryCode });
      setCopied(false);
      setSetupSession(null);
    } catch (cause) {
      setError(passwordConfigured
        ? "新的备用恢复码生成失败，请重试。"
        : errorCopy(cause, "setup"));
    } finally {
      setPending(false);
    }
  };

  const copyRecoveryCode = async () => {
    if (!issuedBackup) return;
    try {
      await navigator.clipboard.writeText(issuedBackup.recoveryCode);
      setCopied(true);
      setError("");
    } catch {
      setError("无法复制恢复码，请手动保存。");
    }
  };

  const enterGalaxy = async () => {
    if (!issuedBackup) return;
    setPending(true);
    try {
      await onAuthenticated(issuedBackup.session);
    } catch (cause) {
      setError(errorCopy(cause, mode));
      setPending(false);
    }
  };

  const switchAccount = async () => {
    if (!onSwitchAccount) return;
    setPending(true);
    setError("");
    try {
      await onSwitchAccount();
    } catch {
      setError("暂时无法退出当前会话，请稍后重试。");
      setPending(false);
    }
  };

  const secretInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    autoComplete: string,
    descriptionId?: string
  ) => (
    <label className="playtest-entry__field">
      <span>{label}</span>
      <div className="playtest-entry__secret-input">
        <input
          type={showPassword ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={12}
          maxLength={128}
          aria-describedby={descriptionId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="playtest-entry__icon-button"
          aria-label={showPassword ? "隐藏密码" : "显示密码"}
          title={showPassword ? "隐藏密码" : "显示密码"}
          onClick={() => setShowPassword((visible) => !visible)}
        >
          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
    </label>
  );

  return (
    <main className="playtest-entry" aria-label="指挥官接入">
      <section className="playtest-entry__console" aria-labelledby="playtest-entry-title">
        <header className="playtest-entry__header">
          <span className="playtest-entry__signal" aria-hidden="true" />
          <div>
            <p>银河联盟指挥网络</p>
            <h1 id="playtest-entry-title">指挥官接入</h1>
          </div>
        </header>

        {issuedBackup ? (
          <div className="playtest-entry__issued">
            <div className="playtest-entry__issued-mark" aria-hidden="true"><Check size={22} /></div>
            <h2>备用恢复码</h2>
            <p>无需用它日常登录，也可以稍后直接进入星图。</p>
            <div className="playtest-entry__recovery-output">
              <output aria-label="备用恢复码内容">{issuedBackup.recoveryCode}</output>
              <button
                type="button"
                className="playtest-entry__icon-button"
                aria-label="复制恢复码"
                title="复制恢复码"
                onClick={() => { void copyRecoveryCode(); }}
              >
                {copied ? <Check size={18} /> : <Copy size={18} />}
              </button>
            </div>
            {error ? <p className="playtest-entry__error" role="alert">{error}</p> : null}
            <button
              type="button"
              className="playtest-entry__primary"
              disabled={pending}
              onClick={() => { void enterGalaxy(); }}
            >
              {pending ? "正在进入" : "进入星图"}
            </button>
          </div>
        ) : setupSession ? (
          <form className="playtest-entry__form" noValidate onSubmit={(event) => { void submitPasswordSetup(event); }}>
            <div className="playtest-entry__issued">
              <div className="playtest-entry__issued-mark" aria-hidden="true"><Check size={22} /></div>
              <h2>{setupSession.passwordConfigured
                ? "生成备用恢复码"
                : initialSetup ? "为旧账号设置密码" : "设置新密码"}</h2>
              <p>{setupSession.passwordConfigured
                ? "新密码已保存，请生成新的备用恢复码。"
                : "设置后使用指挥官名称和密码登录。"}</p>
            </div>
            {setupSession.passwordConfigured ? null : (
              <>
                {secretInput("新密码", password, setPassword, "new-password")}
                {secretInput("确认新密码", confirmPassword, setConfirmPassword, "new-password")}
              </>
            )}
            {error ? <p className="playtest-entry__error" role="alert">{error}</p> : null}
            <button className="playtest-entry__primary" type="submit" disabled={pending}>
              {pending
                ? setupSession.passwordConfigured ? "正在生成" : "正在保存"
                : setupSession.passwordConfigured ? "重试生成备用恢复码" : "保存新密码"}
            </button>
            {onSwitchAccount ? (
              <button
                className="playtest-entry__secondary"
                type="button"
                disabled={pending}
                onClick={() => { void switchAccount(); }}
              >
                使用其他账号登录
              </button>
            ) : null}
          </form>
        ) : (
          <>
            <div className="playtest-entry__tabs" role="tablist" aria-label="接入方式">
              {(["login", "register", "recover"] as const).map((entryMode) => (
                <button
                  key={entryMode}
                  type="button"
                  role="tab"
                  aria-selected={mode === entryMode}
                  onClick={() => switchMode(entryMode)}
                >
                  {entryMode === "login" ? "登录" : entryMode === "register" ? "注册" : "找回账号"}
                </button>
              ))}
            </div>

            {mode === "login" ? (
              <form className="playtest-entry__form" onSubmit={(event) => { void submitLogin(event); }}>
                <label className="playtest-entry__field">
                  <span>指挥官名称</span>
                  <input
                    autoComplete="username"
                    maxLength={24}
                    value={commanderName}
                    onChange={(event) => setCommanderName(event.target.value)}
                  />
                </label>
                {secretInput("密码", password, setPassword, "current-password")}
                {error ? <p className="playtest-entry__error" role="alert">{error}</p> : null}
                <button className="playtest-entry__primary" type="submit" disabled={pending}>
                  {pending ? "正在登录" : "登录"}
                </button>
              </form>
            ) : mode === "register" ? (
              <form className="playtest-entry__form" noValidate onSubmit={(event) => { void submitRegistration(event); }}>
                <label className="playtest-entry__field">
                  <span>指挥官名称</span>
                  <input
                    autoComplete="username"
                    maxLength={24}
                    value={commanderName}
                    onChange={(event) => setCommanderName(event.target.value)}
                  />
                </label>
                {secretInput("密码", password, setPassword, "new-password", "registration-requirements")}
                {secretInput("确认密码", confirmPassword, setConfirmPassword, "new-password", "registration-requirements")}
                <p className="playtest-entry__hint" id="registration-requirements">
                  指挥官名称最多 24 个字符；密码需要 12 至 128 个字符。
                </p>
                <fieldset className="playtest-entry__species">
                  <legend>种族</legend>
                  <div>
                    {SPECIES.map((entry) => (
                      <label key={entry.value}>
                        <input
                          type="radio"
                          name="commander-species"
                          value={entry.value}
                          checked={species === entry.value}
                          onChange={() => setSpecies(entry.value)}
                        />
                        <span>{entry.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {error ? <p className="playtest-entry__error" role="alert">{error}</p> : null}
                <button className="playtest-entry__primary" type="submit" disabled={pending}>
                  {pending ? "正在注册" : "注册账号"}
                </button>
              </form>
            ) : (
              <form className="playtest-entry__form" onSubmit={(event) => { void submitRecovery(event); }}>
                <label className="playtest-entry__field">
                  <span>恢复码</span>
                  <input
                    autoComplete="one-time-code"
                    maxLength={80}
                    value={recoveryCode}
                    onChange={(event) => setRecoveryCode(event.target.value)}
                  />
                </label>
                {error ? <p className="playtest-entry__error" role="alert">{error}</p> : null}
                <button className="playtest-entry__primary" type="submit" disabled={pending}>
                  {pending ? "正在验证" : "验证恢复码"}
                </button>
              </form>
            )}
          </>
        )}
      </section>
    </main>
  );
}
