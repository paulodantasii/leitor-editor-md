import React, { useState, useEffect } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { getCloudProvider } from '../../services/cloud/cloudRegistry';
import { getCloudProviderLabel, isCloudProviderEnabled } from '../../services/cloud/cloudRef';
import { isCloudError } from '../../services/cloud/cloudTypes';
import { executeCleanAppReload } from '../../services/cleanReloadService';
import { ReloadAppConfirmModal } from './ReloadAppConfirmModal';
import { ModalBackButton, ModalCloseButton } from '../ui/ModalNavButtons';
import { CloudProviderId } from '../../types';
import {
  Check,
  Settings,
  Cloud,
  HardDrive,
  LogIn,
  LogOut,
  RotateCw,
  AlertCircle,
  RefreshCw,
  History,
  ArrowRight,
  Copy,
} from 'lucide-react';

export const SettingsModal: React.FC = () => {
  const {
    isSettingsModalOpen,
    cloudAccounts,
    cloudAuthStatus,
    setCloudAccount,
    preferences,
    setPreferences,
    recentDocuments,
    loadRecentDocuments,
    modalHistory,
    navigateToModal,
    goBackModal,
    closeAllModals,
  } = useAppStore(
    useShallow((state) => ({
      isSettingsModalOpen: state.isSettingsModalOpen,
      cloudAccounts: state.cloudAccounts,
      cloudAuthStatus: state.cloudAuthStatus,
      setCloudAccount: state.setCloudAccount,
      preferences: state.preferences,
      setPreferences: state.setPreferences,
      recentDocuments: state.recentDocuments,
      loadRecentDocuments: state.loadRecentDocuments,
      modalHistory: state.modalHistory,
      navigateToModal: state.navigateToModal,
      goBackModal: state.goBackModal,
      closeAllModals: state.closeAllModals,
    }))
  );

  const autoSync = preferences.autoSync !== false;

  const [googleClientId, setGoogleClientId] = useState('');
  const [azureClientId, setAzureClientId] = useState('');
  const [savedProviderKey, setSavedProviderKey] = useState<CloudProviderId | null>(null);
  const [loadingProvider, setLoadingProvider] = useState<CloudProviderId | null>(null);
  const [authErrors, setAuthErrors] = useState<Partial<Record<CloudProviderId, string>>>({});
  const [copiedUri, setCopiedUri] = useState<CloudProviderId | null>(null);
  const [isReloadConfirmOpen, setIsReloadConfirmOpen] = useState(false);
  const [isReloading, setIsReloading] = useState(false);

  const googleOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const azureRedirectUri =
    typeof window !== 'undefined' ? window.location.origin + import.meta.env.BASE_URL : '';

  useEffect(() => {
    if (isSettingsModalOpen) {
      setGoogleClientId(getCloudProvider('googledrive').getStoredClientId());
      setAzureClientId(getCloudProvider('onedrive').getStoredClientId());
      setAuthErrors({});
      setSavedProviderKey(null);
      setCopiedUri(null);
      setIsReloadConfirmOpen(false);
      setIsReloading(false);
      void loadRecentDocuments();
    }
  }, [isSettingsModalOpen, loadRecentDocuments]);

  useEffect(() => {
    if (!isSettingsModalOpen || isReloadConfirmOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (modalHistory.length > 0) {
          goBackModal();
        } else {
          closeAllModals();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSettingsModalOpen, isReloadConfirmOpen, modalHistory.length, goBackModal, closeAllModals]);

  if (!isSettingsModalOpen) return null;

  const handleConfirmReloadApp = async () => {
    if (isReloading) return;
    setIsReloading(true);
    try {
      await executeCleanAppReload();
    } catch (err) {
      console.warn('Erro ao recarregar aplicativo:', err);
      setIsReloading(false);
    }
  };

  const handleSaveClientId = (provider: CloudProviderId) => {
    const raw = provider === 'googledrive' ? googleClientId : azureClientId;
    getCloudProvider(provider).setStoredClientId(raw.trim());
    setSavedProviderKey(provider);
    setAuthErrors((prev) => ({ ...prev, [provider]: undefined }));
    setTimeout(() => {
      setSavedProviderKey((cur) => (cur === provider ? null : cur));
    }, 1500);
  };

  const handleCopyUri = async (provider: CloudProviderId, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUri(provider);
      setTimeout(() => {
        setCopiedUri((cur) => (cur === provider ? null : cur));
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleLogin = async (provider: CloudProviderId, isReconnect: boolean) => {
    const raw = provider === 'googledrive' ? googleClientId : azureClientId;
    const adapter = getCloudProvider(provider);
    if (raw.trim()) {
      adapter.setStoredClientId(raw.trim());
    }
    setLoadingProvider(provider);
    setAuthErrors((prev) => ({ ...prev, [provider]: undefined }));
    try {
      const profile = isReconnect ? await adapter.reconnect() : await adapter.login();
      if (profile || isReconnect) {
        setCloudAccount(provider, profile || cloudAccounts[provider], 'connected');
      }
    } catch (err: any) {
      if (err?.message === 'CLIENT_ID_REQUIRED' || (isCloudError(err) && err.code === 'CLIENT_ID_REQUIRED')) {
        setAuthErrors((prev) => ({
          ...prev,
          [provider]: `Informe e salve o Client ID do ${getCloudProviderLabel(provider)} abaixo antes de conectar.`,
        }));
      } else if (isCloudError(err) && err.code === 'CANCELLED') {
        // usuário fechou popup
      } else {
        setAuthErrors((prev) => ({
          ...prev,
          [provider]: err?.message || `Falha ao conectar com ${getCloudProviderLabel(provider)}.`,
        }));
      }
    } finally {
      setLoadingProvider(null);
    }
  };

  const handleLogout = async (provider: CloudProviderId) => {
    setLoadingProvider(provider);
    setAuthErrors((prev) => ({ ...prev, [provider]: undefined }));
    try {
      await getCloudProvider(provider).logout();
      setCloudAccount(provider, null, 'disconnected');
    } catch (err: any) {
      setAuthErrors((prev) => ({
        ...prev,
        [provider]: err?.message || 'Erro ao desconectar conta.',
      }));
    } finally {
      setLoadingProvider(null);
    }
  };

  const handleToggleProviderEnabled = (provider: CloudProviderId) => {
    const currentlyEnabled = isCloudProviderEnabled(preferences, cloudAccounts, provider);
    setPreferences((prev) => ({
      ...prev,
      enabledCloudProviders: {
        ...(prev.enabledCloudProviders || {}),
        [provider]: !currentlyEnabled,
      },
    }));
  };

  const renderProviderBlock = (provider: CloudProviderId) => {
    const isGoogle = provider === 'googledrive';
    const label = getCloudProviderLabel(provider);
    const profile = cloudAccounts[provider];
    const status = cloudAuthStatus[provider];
    const isEnabled = isCloudProviderEnabled(preferences, cloudAccounts, provider);
    const isCompletelyDisconnected = !profile && status === 'disconnected';
    const clientIdVal = isGoogle ? googleClientId : azureClientId;
    const setClientIdVal = isGoogle ? setGoogleClientId : setAzureClientId;
    const isBusy = loadingProvider === provider;
    const errText = authErrors[provider];
    const uriToCopy = isGoogle ? googleOrigin : azureRedirectUri;
    const uriLabel = isGoogle ? 'Origem JavaScript autorizada:' : 'URI de redirecionamento (SPA):';

    return (
      <div
        key={provider}
        className={`bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-700/80 p-3.5 rounded-xl space-y-3 transition-opacity ${
          isCompletelyDisconnected && !isEnabled ? 'opacity-75' : ''
        }`}
      >
        {/* Linha da Conta + Status */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isGoogle
                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
                  : 'bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400'
              }`}
            >
              {isGoogle ? <HardDrive className="w-4 h-4" /> : <Cloud className="w-4 h-4" />}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  {label}
                </span>
                <span
                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                    status === 'connected'
                      ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300'
                      : status === 'expired'
                      ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300'
                      : !isEnabled
                      ? 'bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {status === 'connected'
                    ? 'Conectado'
                    : status === 'expired'
                    ? 'Sessão expirada'
                    : !isEnabled
                    ? 'Desativado'
                    : 'Desconectado'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {profile
                  ? `${profile.name} (${profile.email})`
                  : !isEnabled
                  ? 'Oculto nos menus do aplicativo'
                  : 'Nenhuma conta conectada'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {status === 'expired' && (
              <button
                type="button"
                onClick={() => handleLogin(provider, true)}
                disabled={isBusy}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-600 text-white flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                <span>Reconectar</span>
              </button>
            )}

            {profile ? (
              <button
                type="button"
                onClick={() => handleLogout(provider)}
                disabled={isBusy}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 flex items-center gap-1 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sair</span>
              </button>
            ) : (
              <>
                {isEnabled && (
                  <button
                    type="button"
                    onClick={() => handleLogin(provider, false)}
                    disabled={isBusy}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold text-white shadow-xs flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 ${
                      isGoogle ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-sky-600 hover:bg-sky-700'
                    }`}
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Conectar</span>
                  </button>
                )}

                {isCompletelyDisconnected && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isEnabled}
                    aria-label={isEnabled ? `Desativar ${label}` : `Ativar ${label}`}
                    title={isEnabled ? `Ocultar ${label} do aplicativo` : `Exibir ${label} no aplicativo`}
                    onClick={() => handleToggleProviderEnabled(provider)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${
                      isEnabled
                        ? isGoogle
                          ? 'bg-emerald-500'
                          : 'bg-sky-500'
                        : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        isEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {(isEnabled || Boolean(profile)) && (
          <>
            {/* Input Client ID */}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={clientIdVal}
                onChange={(e) => setClientIdVal(e.target.value)}
                placeholder={
                  isGoogle
                    ? 'Google OAuth Client ID (ex: 123456-abc.apps.googleusercontent.com)'
                    : 'Azure Client ID (ex: 00000000-0000-0000-0000-000000000000)'
                }
                className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={() => handleSaveClientId(provider)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-all flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {savedProviderKey === provider ? (
                  <>
                    <Check className="w-3.5 h-3.5" /> Salvo!
                  </>
                ) : (
                  'Salvar Chave'
                )}
              </button>
            </div>

            {/* Dica de Origem / URI com 1 clique para copiar */}
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-800/70 px-2.5 py-1.5 rounded-lg border border-slate-200/70 dark:border-slate-700/70">
              <span className="truncate">
                <span className="font-medium">{uriLabel}</span>{' '}
                <code className="font-mono text-slate-700 dark:text-slate-300">{uriToCopy}</code>
              </span>
              <button
                type="button"
                onClick={() => handleCopyUri(provider, uriToCopy)}
                className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedUri === provider ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" /> Copiado
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" /> Copiar
                  </>
                )}
              </button>
            </div>

            {errText && (
              <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 rounded-lg p-2.5 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errText}</span>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={() => {
        if (!isReloadConfirmOpen) closeAllModals();
      }}
    >
      <div
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 w-full max-w-[min(94vw,1280px)] p-6 space-y-5 animate-in zoom-in-95 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-700 pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {modalHistory.length > 0 && (
              <ModalBackButton onClick={() => goBackModal()} title="Voltar" />
            )}
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Settings className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-bold text-slate-800 dark:text-slate-100">
                Configurações
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Integração com nuvem e manutenção do aplicativo
              </p>
            </div>
          </div>
          <ModalCloseButton onClick={() => closeAllModals()} />
        </div>

        {/* Seção 1: Contas na Nuvem (Google Drive & OneDrive) */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <Cloud className="w-3.5 h-3.5 text-emerald-500" />
            <span>Contas na Nuvem (Google Drive &amp; OneDrive)</span>
          </div>

          {renderProviderBlock('googledrive')}
          {renderProviderBlock('onedrive')}
        </div>

        {/* Seção 2: Sincronização & Backups */}
        <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-700/70">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <RefreshCw className="w-3.5 h-3.5 text-emerald-500" />
            <span>Sincronização &amp; Backups</span>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-700/80 p-3.5 rounded-xl flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Sincronização Automática
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Sincroniza alterações automaticamente em segundo plano em arquivos locais, Google Drive e OneDrive. Quando desativada, use o botão <strong>Sincronizar</strong> (ou Ctrl+S) manualmente.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSync}
              aria-label="Sincronização Automática"
              onClick={() => setPreferences({ autoSync: !autoSync })}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900 ${
                autoSync ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                  autoSync ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-700/80 p-3.5 rounded-xl flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                <History className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Histórico de Versões e Backups
                  </span>
                  {recentDocuments.length > 0 && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                      {recentDocuments.length}/30
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed mt-0.5">
                  Cofre oculto de segurança com até 10 versões salvas por arquivo para recuperação em caso de falhas ou perda acidental.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigateToModal({ modal: 'recent' })}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-500 hover:bg-amber-600 text-white shadow-xs flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
            >
              <span>Ver Backups</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Seção 3: Sistema & Cache */}
        <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-700/70">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Sistema &amp; Atualização
          </div>
          <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-700/80 p-3.5 rounded-xl flex items-center justify-between gap-3">
            <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Limpa o cache de ativos estáticos, fecha todas as abas abertas e recarrega a versão mais recente do aplicativo (seus documentos salvos são preservados).
            </div>
            <button
              type="button"
              onClick={() => setIsReloadConfirmOpen(true)}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-300/80 dark:hover:bg-slate-600 flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5 text-blue-500" />
              <span>Recarregar App</span>
            </button>
          </div>
        </div>
      </div>
      {isReloadConfirmOpen && (
        <ReloadAppConfirmModal
          isOpen={isReloadConfirmOpen}
          isReloading={isReloading}
          onClose={() => setIsReloadConfirmOpen(false)}
          onConfirmReload={handleConfirmReloadApp}
        />
      )}
    </div>
  );
};
