/**
 * PreCapturePage — Configuração pré-captura do Lexato Desktop.
 *
 * Reestruturada para suportar dois modos de captura:
 * - Web: fluxo existente (UrlInput + CaptureTypeCards + PermissionsChecklist + GuidelinesModal)
 * - WhatsApp Desktop: WhatsAppSetupPanel + PermissionsChecklist + GuidelinesModal (variante whatsapp)
 *
 * O primeiro passo é a seleção de modo via CaptureModeCards.
 * Detecção de web.whatsapp.com no UrlInput exibe WhatsAppDetectionModal.
 *
 * Valida: Requisitos 1.1-1.7, 3.1-3.7, 7.1-7.6, 25.1-25.4
 */
import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { isValidUrl, normalizeUrl } from '@lexato/schemas';
import { useNavigationStore } from '../stores/navigation-store';
import { useCreditsStore } from '../stores/credits-store';
import { useCaptureStore } from '../stores/capture-store';
import { usePermissionsStore } from '../stores/permissions-store';
import { useAuthStore } from '../stores/auth-store';
import { getPisaErrorFeedback } from '../utils/pisa-error-feedback';
import lexatoLogo from '../assets/lexato-logo.svg';

import Tooltip from '../components/Tooltip';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import {
  ArrowLeft as ArrowLeftIcon,
  Zap as ZapIcon,
  Shield as ShieldIcon,
  Loader2,
  AlertTriangle as AlertTriangleIcon,
  X as XIcon,
  Globe as GlobeIcon,
  MessageCircle as MessageCircleIcon,
} from 'lucide-react';
import GuidelinesModal from '../components/GuidelinesModal';
import UrlInput from '../components/UrlInput';
import CaptureTypeCards from '../components/CaptureTypeCards';
import UrlPreviewCard from '../components/UrlPreviewCard';
import PermissionsStatusBadge from '../components/PermissionsStatusBadge';
import PermissionsSheet from '../components/PermissionsSheet';
import CaptureModeCards from '../components/CaptureModeCards';
import WhatsAppSetupPanel from '../components/WhatsAppSetupPanel';
import WhatsAppDetectionModal from '../components/WhatsAppDetectionModal';
import { isNavigationRequiredDomain } from '../utils/navigation-required-domains';
import type { CaptureMode } from '../components/CaptureModeCards';

// ─── Tipos ──────────────────────────────────────────────────────

type CaptureType = 'screenshot' | 'video';

interface PreviewData {
  screenshot: string;
  favicon: string | null;
  title: string;
  finalUrl: string;
}

// ─── Componente principal ───────────────────────────────────────

export default function PreCapturePage(): React.JSX.Element {
  const navigate = useNavigationStore((s) => s.navigate);
  const { balance, isLoading: isBalanceLoading, fetchBalance } = useCreditsStore();

  // ─── Estado do modo de captura ────────────────────────────────
  const [captureMode, setCaptureMode] = useState<CaptureMode | null>(null);

  // ─── Estado do fluxo web ──────────────────────────────────────
  const [url, setUrl] = useState('');
  const [captureType, setCaptureType] = useState<CaptureType | null>(null);
  const [guidelinesConfirmed, setGuidelinesConfirmed] = useState(false);
  const [guidelinesConfirmedAt, setGuidelinesConfirmedAt] = useState<Date | null>(null);
  const [showGuidelinesModal, setShowGuidelinesModal] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [showPermissionsSheet, setShowPermissionsSheet] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [pasteFlash, setPasteFlash] = useState(false);
  const [shakeFields, setShakeFields] = useState(false);

  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPreviewUrlRef = useRef<string>('');

  // ─── Estado do fluxo WhatsApp ─────────────────────────────────
  const [whatsappReady, setWhatsappReady] = useState(false);
  const [showWhatsAppDetectionModal, setShowWhatsAppDetectionModal] = useState(false);

  const { allRequiredGranted, checkPermissions: checkPerms, reset: resetPermissions } = usePermissionsStore();

  // Alerta de erro PISA
  const captureError = useCaptureStore((s) => s.error);
  const captureErrorCode = useCaptureStore((s) => s.pisaResult?.errorCode);
  const captureStatus = useCaptureStore((s) => s.status);
  const whatsappThumbnail = useCaptureStore((s) => s.externalApp?.windowInfo?.thumbnail ?? null);
  const [pisaAlert, setPisaAlert] = useState<{ title: string; description: string } | null>(null);

  useEffect(() => {
    if (captureStatus === 'pisa_failed' && captureError) {
      const feedback = getPisaErrorFeedback(captureErrorCode, captureError);
      setPisaAlert({ title: feedback.title, description: feedback.description });
      useCaptureStore.setState({ status: 'idle', error: null, pisaResult: null });
    }
  }, [captureStatus, captureError, captureErrorCode]);

  const urlIsValid = useMemo(() => isValidUrl(url), [url]);
  const resolvedUrl = useMemo(() => normalizeUrl(url), [url]);

  const navigationRequired = useMemo(
    () => urlIsValid && isNavigationRequiredDomain(resolvedUrl),
    [urlIsValid, resolvedUrl],
  );

  // Auto-seleciona "video" quando o domínio requer navegação
  useEffect(() => {
    if (navigationRequired && captureType === 'screenshot') {
      setCaptureType('video');
    }
  }, [navigationRequired, captureType]);

  // Detecção de web.whatsapp.com no campo de URL (Requisito 1.4)
  useEffect(() => {
    if (captureMode === 'web' && urlIsValid && resolvedUrl.includes('web.whatsapp.com')) {
      setShowWhatsAppDetectionModal(true);
    }
  }, [captureMode, urlIsValid, resolvedUrl]);

  // Maximizar janela e travar resize ao montar; verificar permissões base
  useEffect(() => {
    useAuthStore.getState().restoreSession().then(() => {
      fetchBalance();
    });
    checkPerms();
    window.lexatoAPI.window.maximize();
    window.lexatoAPI.window.lockResize();
    return () => {
      window.lexatoAPI.window.unlockResize();
      resetPermissions();
    };
  }, [fetchBalance, checkPerms, resetPermissions]);

  // Re-verificar permissões quando tipo de captura ou modo muda
  useEffect(() => {
    if (captureMode === 'whatsapp_desktop') {
      checkPerms('whatsapp_desktop');
    } else if (captureType) {
      checkPerms(captureType);
    }
  }, [captureType, captureMode, checkPerms]);

  // Debounce para gerar preview quando URL é válida.
  // Preserva o preview existente se a URL resolvida não mudou,
  // evitando recarregamento desnecessário ao abrir/fechar modais.
  useEffect(() => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);

    if (!urlIsValid || captureMode !== 'web') {
      setPreview(null);
      setIsLoadingPreview(false);
      lastPreviewUrlRef.current = '';
      return;
    }

    // Se a URL resolvida não mudou, mantém o preview atual
    if (resolvedUrl === lastPreviewUrlRef.current && preview) {
      return;
    }

    setPreview(null);
    setIsLoadingPreview(false);

    previewTimerRef.current = setTimeout(async () => {
      setIsLoadingPreview(true);
      try {
        const result = await window.lexatoAPI.urlPreview.generate(resolvedUrl);
        if (result) {
          setPreview(result);
          lastPreviewUrlRef.current = resolvedUrl;
        }
      } catch { /* preview falhou — não bloqueia o fluxo */ }
      finally { setIsLoadingPreview(false); }
    }, 1200);

    return () => { if (previewTimerRef.current) clearTimeout(previewTimerRef.current); };
  }, [url, urlIsValid, resolvedUrl, captureMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Validação ────────────────────────────────────────────────

  const webErrors = useMemo(() => {
    const r: Record<string, string> = {};
    if (!url.trim()) r.url = 'Informe a URL de início da captura.';
    else if (!urlIsValid) r.url = 'URL inválida. Informe um endereço válido (ex: exemplo.com.br).';
    if (!captureType) r.captureType = 'Selecione o tipo de captura.';
    if (!guidelinesConfirmed) r.guidelines = 'Confirme as orientações de segurança.';
    return r;
  }, [url, urlIsValid, captureType, guidelinesConfirmed]);

  const whatsappErrors = useMemo(() => {
    const r: Record<string, string> = {};
    if (!whatsappReady) r.whatsapp = 'WhatsApp Desktop precisa estar detectado.';
    if (!guidelinesConfirmed) r.guidelines = 'Confirme as orientações de segurança.';
    return r;
  }, [whatsappReady, guidelinesConfirmed]);

  const errors = captureMode === 'whatsapp_desktop' ? whatsappErrors : webErrors;
  const isFormValid = Object.keys(errors).length === 0;

  // ─── Handlers ─────────────────────────────────────────────────

  const handleSelectMode = useCallback((mode: CaptureMode) => {
    setCaptureMode(mode);
    // Reseta estado ao trocar de modo
    setGuidelinesConfirmed(false);
    setGuidelinesConfirmedAt(null);
    setShowErrors(false);
    setCaptureType(null);
    setUrl('');
    setWhatsappReady(false);
    setPreview(null);
    lastPreviewUrlRef.current = '';
  }, []);

  const handleSelectCaptureType = useCallback((type: CaptureType) => {
    setCaptureType(type);
    if (!guidelinesConfirmed) setShowGuidelinesModal(true);
  }, [guidelinesConfirmed]);

  const handleGuidelinesConfirm = useCallback(() => {
    setGuidelinesConfirmed(true);
    setGuidelinesConfirmedAt(new Date());
    setShowGuidelinesModal(false);
  }, []);

  const handleGuidelinesCancel = useCallback(() => {
    if (captureMode === 'web') setCaptureType(null);
    setShowGuidelinesModal(false);
  }, [captureMode]);

  const handleWhatsAppReady = useCallback((windowInfo: { sourceId: string; name: string; thumbnail: string; appIcon: string | null }) => {
    setWhatsappReady(true);
    useCaptureStore.getState().setExternalAppWindowInfo(windowInfo);
    // Abrir orientações automaticamente quando WhatsApp é detectado
    if (!guidelinesConfirmed) setShowGuidelinesModal(true);
  }, [guidelinesConfirmed]);

  const handleWhatsAppDetectionSwitch = useCallback(() => {
    setShowWhatsAppDetectionModal(false);
    handleSelectMode('whatsapp_desktop');
  }, [handleSelectMode]);

  const handlePaste = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrl(text.trim());
        setPasteFlash(true);
        setTimeout(() => setPasteFlash(false), 600);
      }
    } catch { /* clipboard indisponível */ }
  }, []);

  const handleInputPaste = useCallback(() => {
    setPasteFlash(true);
    setTimeout(() => setPasteFlash(false), 600);
  }, []);

  const handleStartCapture = useCallback(() => {
    if (!isFormValid || !allRequiredGranted) {
      setShowErrors(true);
      setShakeFields(true);
      setTimeout(() => setShakeFields(false), 300);
      return;
    }

    setIsStarting(true);

    if (captureMode === 'whatsapp_desktop') {
      useCaptureStore.getState().configure({
        url: 'https://web.whatsapp.com',
        captureType: 'video',
        captureMode: 'whatsapp_desktop',
      });
    } else {
      useCaptureStore.getState().configure({
        url: resolvedUrl,
        captureType: captureType!,
        captureMode: 'web',
      });
    }

    setTimeout(() => navigate('capture'), 300);
  }, [isFormValid, allRequiredGranted, captureMode, resolvedUrl, captureType, navigate]);

  const handleBack = useCallback(() => {
    if (captureMode !== null) {
      // Voltar à seleção de modo
      setCaptureMode(null);
      setGuidelinesConfirmed(false);
      setGuidelinesConfirmedAt(null);
      setShowErrors(false);
      setCaptureType(null);
      setUrl('');
      setWhatsappReady(false);
      setPreview(null);
      lastPreviewUrlRef.current = '';
      return;
    }
    // Voltar ao dashboard
    window.lexatoAPI.window.unlockResize();
    window.lexatoAPI.window.unmaximize();
    window.lexatoAPI.window.switchToWeb();
  }, [captureMode]);

  const hasPreview = preview !== null && !isLoadingPreview;

  // Layout de 2 colunas sempre que um modo estiver selecionado
  const showTwoColumns = captureMode !== null;

  // Determinar se o botão "Iniciar Captura" deve estar habilitado
  const canStart = captureMode !== null && isFormValid && guidelinesConfirmed && allRequiredGranted && !isStarting;

  return (
    <div className="min-h-screen flex flex-col relative">
      {/* Background aurora */}
      <div className="fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-0 bg-[#0a0a0c]" />
        <div className="absolute rounded-full blur-[120px] w-[60vw] h-[60vw] max-w-[800px] max-h-[800px] -top-[20%] -right-[5%]"
          style={{ background: 'radial-gradient(circle, hsla(160,80%,45%,0.10) 0%, hsla(160,70%,35%,0.03) 50%, transparent 70%)', animation: 'drift1 25s ease-in-out infinite' }} />
        <div className="absolute rounded-full blur-[120px] w-[45vw] h-[45vw] max-w-[600px] max-h-[600px] -bottom-[15%] -left-[10%]"
          style={{ background: 'radial-gradient(circle, hsla(160,70%,40%,0.06) 0%, hsla(160,60%,30%,0.02) 50%, transparent 70%)', animation: 'drift2 30s ease-in-out infinite' }} />
      </div>

      {/* Header */}
      <header className="relative z-10 border-b border-white/[0.06] bg-[#0a0a0c]/80 backdrop-blur-xl" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <div className="max-w-7xl mx-auto px-8 py-4 flex items-center justify-between" style={{ paddingLeft: '80px' }}>
          <div className="flex items-center gap-4" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <Tooltip text={captureMode !== null ? 'Voltar à seleção de modo' : 'Voltar ao Dashboard'} position="bottom">
              <button type="button" onClick={handleBack} aria-label={captureMode !== null ? 'Voltar à seleção de modo' : 'Voltar ao Dashboard'}
                className="text-emerald-400/60 hover:text-emerald-400 hover:bg-white/[0.04] transition-all rounded-lg p-2 -ml-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                <ArrowLeftIcon className="h-5 w-5" />
              </button>
            </Tooltip>
            <div className="flex items-center gap-3">
              <img src={lexatoLogo} alt="Lexato" className="h-7 w-auto" />
              <div className="h-5 w-px bg-white/10" aria-hidden="true" />
              <h1 className="text-sm font-medium text-white/70">Nova Captura</h1>
            </div>
          </div>
          <Tooltip text="Seu saldo atual. Cada captura aprovada consome 1 crédito." position="bottom">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06] cursor-help" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
              <ZapIcon className="h-3.5 w-3.5 text-emerald-400" />
              {isBalanceLoading ? (
                <Skeleton variant="text" width={80} height={16} />
              ) : (
                <span className="text-xs font-medium text-white/70 anim-fade-in">{balance} {balance === 1 ? 'crédito' : 'créditos'}</span>
              )}
            </div>
          </Tooltip>
        </div>
      </header>

      {/* Conteúdo principal */}
      <main className="relative z-10 flex-1 flex items-start justify-center py-8">
        <div className={`w-full max-w-7xl mx-auto px-8 grid gap-8 items-start ${showTwoColumns ? 'grid-cols-1 lg:grid-cols-5' : 'grid-cols-1 max-w-3xl'}`} style={{ paddingLeft: '80px' }}>

          {/* Formulário */}
          <div className={`space-y-6 ${showTwoColumns ? 'lg:col-span-3' : ''}`}>
            {/* Alerta de erro PISA */}
            {pisaAlert && (
              <div role="alert" className="anim-slide-up opacity-0 flex items-start gap-3 px-4 py-3.5 rounded-xl bg-red-500/[0.08] border border-red-500/20">
                <AlertTriangleIcon className="h-5 w-5 text-red-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-red-400">{pisaAlert.title}</p>
                  <p className="text-xs text-red-400/70 mt-1 leading-relaxed">{pisaAlert.description}</p>
                </div>
                <button type="button" onClick={() => setPisaAlert(null)} aria-label="Fechar alerta"
                  className="text-red-400/50 hover:text-red-400 transition-colors flex-shrink-0 p-0.5 rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                  <XIcon className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="anim-slide-up stagger-1 opacity-0">
              <h2 className="text-xl font-semibold text-white">Configurar captura</h2>
              <p className="text-sm text-white/40 mt-1">
                {captureMode === null
                  ? 'Selecione o modo de captura para começar.'
                  : captureMode === 'whatsapp_desktop'
                    ? 'Configure a captura do WhatsApp Desktop.'
                    : 'Informe a URL e o tipo de captura para iniciar.'}
              </p>
            </div>

            {/* Seleção de modo — colapsa após seleção para otimizar espaço (Requisito 1.1) */}
            <div className="anim-slide-up stagger-2 opacity-0">
              <CaptureModeCards
                captureMode={captureMode}
                onSelect={handleSelectMode}
                showError={false}
                onClear={handleBack}
              />
            </div>

            {/* ─── Fluxo Web ─────────────────────────────────────── */}
            {captureMode === 'web' && (
              <>
                <div className={`anim-slide-up stagger-1 opacity-0 ${shakeFields && showErrors && !!webErrors.url ? 'anim-shake' : ''}`}>
                  <UrlInput
                    url={url} onChange={setUrl} urlIsValid={urlIsValid} resolvedUrl={resolvedUrl}
                    isLoadingPreview={isLoadingPreview} pasteFlash={pasteFlash}
                    showError={showErrors && !!webErrors.url} errorMessage={webErrors.url}
                    onPaste={handlePaste} onInputPaste={handleInputPaste}
                  />
                </div>

                {urlIsValid && (
                  <div className={`anim-slide-up stagger-1 opacity-0 ${shakeFields && showErrors && !!webErrors.captureType ? 'anim-shake' : ''}`}>
                    <CaptureTypeCards
                      captureType={captureType} onSelect={handleSelectCaptureType}
                      showError={showErrors && !!webErrors.captureType} errorMessage={webErrors.captureType}
                      navigationRequired={navigationRequired}
                    />
                  </div>
                )}

                {urlIsValid && (
                  <div className="anim-slide-up stagger-2 opacity-0">
                    <PermissionsStatusBadge onOpenSheet={() => setShowPermissionsSheet(true)} />
                  </div>
                )}
              </>
            )}

            {/* ─── Fluxo WhatsApp Desktop ────────────────────────── */}
            {captureMode === 'whatsapp_desktop' && (
              <>
                <div className="anim-slide-up stagger-1 opacity-0">
                  <WhatsAppSetupPanel onReady={handleWhatsAppReady} />
                </div>

                <div className="anim-slide-up stagger-2 opacity-0">
                  <PermissionsStatusBadge onOpenSheet={() => setShowPermissionsSheet(true)} />
                </div>
              </>
            )}

            {/* Status das orientações — clicável para reler */}
            {captureMode !== null && guidelinesConfirmed && (
              <button type="button" onClick={() => setShowGuidelinesModal(true)}
                className="w-full flex items-center gap-2 px-4 py-3 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/20 hover:bg-emerald-500/[0.10] hover:border-emerald-500/30 transition-all cursor-pointer anim-fade-in text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                <ShieldIcon className="h-4 w-4 text-emerald-400 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <span className="text-xs text-emerald-400/80">Orientações de segurança confirmadas</span>
                  {guidelinesConfirmedAt && (
                    <span className="block text-[10px] text-emerald-400/40 mt-0.5">
                      Aceitas em {guidelinesConfirmedAt.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  )}
                </div>
                <span className="text-[10px] text-emerald-400/40 flex-shrink-0">Reler</span>
              </button>
            )}

            {/* Nota sobre créditos */}
            {captureMode !== null && (
              <div className="anim-slide-up stagger-3 opacity-0 flex items-start gap-2 px-4 py-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
                <Tooltip text="O crédito só será descontado após você revisar e aprovar a captura na tela de prévia." position="right">
                  <ZapIcon className="h-3.5 w-3.5 text-emerald-400/50 mt-0.5 flex-shrink-0 cursor-help" />
                </Tooltip>
                <p className="text-[11px] text-white/30 leading-relaxed">
                  Nenhum crédito será abatido automaticamente. Você revisará a captura na tela de prévia e só consumirá 1 crédito ao aprovar a evidência.
                </p>
              </div>
            )}

            {/* Botões de ação */}
            {captureMode !== null && (
              <div className="anim-slide-up stagger-4 opacity-0 flex gap-3 pt-2">
                <Button variant="secondary" onClick={handleBack} aria-label="Voltar"
                  className="px-5 py-3 rounded-xl">
                  Voltar
                </Button>
                <Tooltip text={!allRequiredGranted ? 'Permissões obrigatórias pendentes. Conceda todas as permissões necessárias antes de iniciar.' : !guidelinesConfirmed ? 'Confirme as orientações de segurança primeiro.' : !isFormValid ? 'Preencha todos os campos obrigatórios.' : 'Iniciar o processo de captura forense.'} position="top">
                  <Button
                    variant="primary"
                    size="lg"
                    onClick={handleStartCapture}
                    disabled={!canStart}
                    isLoading={isStarting}
                    loadingText="Preparando ambiente seguro..."
                    leftIcon={!isStarting ? <ShieldIcon className="h-4 w-4" /> : undefined}
                    rightIcon={!isStarting ? (
                      <svg className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" />
                      </svg>
                    ) : undefined}
                    aria-label="Iniciar Captura"
                    className="flex-1 rounded-xl px-6 py-3.5 text-sm font-semibold group"
                  >
                    Iniciar Captura
                  </Button>
                </Tooltip>
              </div>
            )}
          </div>

          {/* Coluna de preview — permanente quando um modo está selecionado */}
          {showTwoColumns && (
            <div className="hidden lg:block lg:col-span-2 anim-fade-in">
              <div className="sticky top-8">
                {captureMode === 'web' && isLoadingPreview ? (
                  /* Estado: carregando preview web */
                  <div className="rounded-2xl bg-white/[0.02] border border-white/[0.06] backdrop-blur-xl p-5">
                    <div className="flex items-center gap-2 mb-4">
                      <GlobeIcon className="h-4 w-4 text-white/20" aria-hidden="true" />
                      <span className="text-xs text-white/30 font-medium">Preview da página</span>
                    </div>
                    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] overflow-hidden">
                      <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.06] bg-white/[0.02]">
                        <div className="flex gap-1.5">
                          <Skeleton variant="circle" width={8} height={8} />
                          <Skeleton variant="circle" width={8} height={8} />
                          <Skeleton variant="circle" width={8} height={8} />
                        </div>
                        <Skeleton variant="rect" className="flex-1 h-5" />
                      </div>
                      <div className="h-[280px] w-full bg-white/[0.01] flex flex-col items-center justify-center gap-3">
                        <Loader2 className="h-6 w-6 text-emerald-400/40 animate-spin" aria-hidden="true" />
                        <span className="text-xs text-white/25">Carregando preview...</span>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <Skeleton variant="circle" width={16} height={16} />
                      <Skeleton variant="text" width={128} className="h-3" />
                    </div>
                  </div>
                ) : captureMode === 'web' && hasPreview && preview ? (
                  /* Estado: preview web carregado */
                  <div className="anim-fade-in">
                    <UrlPreviewCard preview={preview} />
                  </div>
                ) : captureMode === 'whatsapp_desktop' ? (
                  /* Preview do WhatsApp — mostra thumbnail da janela detectada ou placeholder */
                  <div className="rounded-2xl bg-white/[0.02] border border-white/[0.06] backdrop-blur-xl p-5">
                    <div className="flex items-center gap-2 mb-4">
                      <MessageCircleIcon className="h-4 w-4 text-emerald-400/50" aria-hidden="true" />
                      <span className="text-xs font-medium text-emerald-400/40 uppercase tracking-wider">Preview</span>
                    </div>
                    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] overflow-hidden">
                      {/* Barra de título estilo app nativo (sem barra de endereço) */}
                      <div className="flex items-center gap-2.5 px-3 py-2 border-b border-white/[0.06] bg-white/[0.02]">
                        <div className="flex gap-1.5" aria-hidden="true">
                          <div className="w-2.5 h-2.5 rounded-full bg-[#FF5F57]" />
                          <div className="w-2.5 h-2.5 rounded-full bg-[#FEBC2E]" />
                          <div className="w-2.5 h-2.5 rounded-full bg-[#28C840]" />
                        </div>
                        <div className="flex-1 flex items-center justify-center gap-1.5">
                          <MessageCircleIcon className="h-3 w-3 text-emerald-400/40" />
                          <span className="text-[10px] text-white/50 font-medium">WhatsApp Desktop</span>
                        </div>
                      </div>
                      {whatsappReady && whatsappThumbnail ? (
                        <div className="overflow-hidden max-h-[360px] anim-fade-in">
                          <img
                            src={whatsappThumbnail}
                            alt="Janela do WhatsApp Desktop"
                            className="w-full object-cover object-top"
                          />
                        </div>
                      ) : (
                        <div className="h-[280px] w-full bg-white/[0.01] flex flex-col items-center justify-center gap-4">
                          <div className="w-16 h-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center">
                            <MessageCircleIcon className="h-7 w-7 text-white/10" />
                          </div>
                          <div className="text-center space-y-1">
                            <p className="text-xs text-white/25">Aguardando detecção</p>
                            <p className="text-[10px] text-white/15">O preview aparecerá quando o WhatsApp for detectado</p>
                          </div>
                        </div>
                      )}
                    </div>
                    {whatsappReady && (
                      <div className="mt-3 space-y-1 anim-fade-in">
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                          <p className="text-xs text-white/50">WhatsApp Desktop conectado</p>
                        </div>
                        <p className="text-[10px] text-white/30 pl-4">
                          A captura será feita da janela ativa do WhatsApp
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Estado: placeholder vazio (modo web, sem URL válida) */
                  <div className="rounded-2xl bg-white/[0.02] border border-white/[0.06] backdrop-blur-xl p-5">
                    <div className="flex items-center gap-2 mb-4">
                      <GlobeIcon className="h-4 w-4 text-white/15" aria-hidden="true" />
                      <span className="text-xs text-white/20 font-medium">Preview da página</span>
                    </div>
                    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] overflow-hidden">
                      <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.06] bg-white/[0.02]">
                        <div className="flex gap-1.5" aria-hidden="true">
                          <div className="w-2 h-2 rounded-full bg-white/[0.06]" />
                          <div className="w-2 h-2 rounded-full bg-white/[0.04]" />
                          <div className="w-2 h-2 rounded-full bg-white/[0.04]" />
                        </div>
                        <div className="flex-1 h-5 rounded-md bg-white/[0.03]" />
                      </div>
                      <div className="h-[280px] w-full bg-white/[0.01] flex flex-col items-center justify-center gap-4">
                        <div className="w-16 h-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center">
                          <GlobeIcon className="h-7 w-7 text-white/10" />
                        </div>
                        <div className="text-center space-y-1">
                          <p className="text-xs text-white/25">Informe uma URL para visualizar</p>
                          <p className="text-[10px] text-white/15">O preview será gerado automaticamente</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Modais */}
      <GuidelinesModal
        open={showGuidelinesModal}
        onConfirm={handleGuidelinesConfirm}
        onCancel={handleGuidelinesCancel}
        variant={captureMode === 'whatsapp_desktop' ? 'whatsapp_desktop' : 'web'}
      />

      <WhatsAppDetectionModal
        open={showWhatsAppDetectionModal}
        onSwitchMode={handleWhatsAppDetectionSwitch}
        onClose={() => setShowWhatsAppDetectionModal(false)}
      />

      <PermissionsSheet
        open={showPermissionsSheet}
        onClose={() => setShowPermissionsSheet(false)}
      />

      <style>{`
        @keyframes drift1 { 0%,100%{transform:translate(0,0) scale(1)} 33%{transform:translate(-40px,25px) scale(1.05)} 66%{transform:translate(20px,-15px) scale(0.95)} }
        @keyframes drift2 { 0%,100%{transform:translate(0,0) scale(1)} 33%{transform:translate(30px,-35px) scale(1.08)} 66%{transform:translate(-20px,20px) scale(0.92)} }
      `}</style>
    </div>
  );
}
