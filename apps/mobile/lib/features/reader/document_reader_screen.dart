import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../subscriptions/subscription_api_client.dart';
import '../subscriptions/subscription_screen.dart';
import 'pdf_page_renderer.dart';
import 'reader_api_client.dart';
import 'reader_models.dart';
import 'reader_watermark_overlay.dart';
import 'screen_security_service.dart';

const Set<String> _subscriptionGateCodes = {
  'NO_SUBSCRIPTION',
  'SUBSCRIPTION_EXPIRED',
  'CATEGORY_NOT_COVERED',
  'DIGITAL_SALES_DISABLED',
};

const Set<String> _refreshableTempLinkCodes = {
  'TEMP_LINK_EXPIRED',
  'TEMP_LINK_EXHAUSTED',
};

const Set<String> _tempLinkSecurityCodes = {
  'TEMP_LINK_EXPIRED',
  'TEMP_LINK_EXHAUSTED',
  'TEMP_LINK_REVOKED',
  'TEMP_LINK_OWNER_MISMATCH',
  'TEMP_LINK_INVALID',
  'TEMP_LINK_INVALID_SIGNATURE',
  'TEMP_LINK_REQUIRED',
};

/// Lecteur PDF intégré protégé (Étapes 6.4 & 6.5) :
/// - Lecture page par page uniquement dans l'application (aucun téléchargement, aucun partage, aucune copie).
/// - Protection anti-capture d'écran Android (FLAG_SECURE) et iOS (couche sécurisée + détection de capture).
/// - Voile de confidentialité automatique en cas de capture d'écran ou passage en arrière-plan.
/// - Filigrane discret avec le nom et le numéro du lecteur sur chaque page.
class DocumentReaderScreen extends StatefulWidget {
  const DocumentReaderScreen({
    super.key,
    required this.documentId,
    required this.authController,
    this.documentTitle,
    this.readerClient,
    this.subscriptionClient,
    this.screenSecurityService,
    this.pdfPageRenderer,
    this.apiBaseUrl,
  });

  final String documentId;
  final String? documentTitle;
  final AuthController authController;
  final ReaderApiClient? readerClient;
  final SubscriptionApiClient? subscriptionClient;
  final ScreenSecurityService? screenSecurityService;
  final PdfPageRenderer? pdfPageRenderer;
  final String? apiBaseUrl;

  @override
  State<DocumentReaderScreen> createState() => _DocumentReaderScreenState();
}

class _DocumentReaderScreenState extends State<DocumentReaderScreen>
    with WidgetsBindingObserver {
  late final ReaderApiClient _readerClient =
      widget.readerClient ?? HttpReaderApiClient(baseUrl: widget.apiBaseUrl);
  late final SubscriptionApiClient _subscriptionClient =
      widget.subscriptionClient ?? HttpSubscriptionApiClient(baseUrl: widget.apiBaseUrl);
  late final ScreenSecurityService _screenSecurity =
      widget.screenSecurityService ?? MethodChannelScreenSecurityService();
  late final PdfPageRenderer _pdfRenderer =
      widget.pdfPageRenderer ?? MethodChannelPdfPageRenderer();

  final PageController _pageController = PageController();
  final Map<int, RenderedPdfPage> _pageCache = <int, RenderedPdfPage>{};
  final Set<int> _loadingPages = <int>{};
  final Map<int, String> _pageErrors = <int, String>{};

  ReaderSession? _session;
  String? _pendingTempLinkId;
  PdfDocumentHandle? _pdfHandle;
  Uint8List? _pdfBytes;
  DateTime? _sessionStartedAt;
  final Set<int> _reportedPages = <int>{};
  final Set<int> _pendingPagesToReport = <int>{};

  bool _isLoading = true;
  String? _errorCode;
  String? _errorMessage;
  int _currentPageIndex = 0;
  int _pageCount = 0;

  bool _isScreenCaptured = false;
  bool _isAppInactive = false;
  bool _screenshotAttemptDetected = false;
  StreamSubscription<bool>? _captureSub;
  StreamSubscription<void>? _screenshotSub;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _activateScreenProtection();
    Future.microtask(_loadDocument);
  }

  Future<void> _activateScreenProtection() async {
    await _screenSecurity.enableProtection();
    final captured = await _screenSecurity.isScreenCaptured();
    if (mounted && captured) {
      setState(() => _isScreenCaptured = true);
    }

    _captureSub = _screenSecurity.onScreenCaptureChanged.listen((capturedNow) {
      if (!mounted) return;
      setState(() {
        _isScreenCaptured = capturedNow;
      });
    });

    _screenshotSub = _screenSecurity.onScreenshotDetected.listen((_) {
      if (!mounted) return;
      setState(() {
        _screenshotAttemptDetected = true;
      });
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final shouldHide = state == AppLifecycleState.inactive ||
        state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden;
    if (shouldHide != _isAppInactive && mounted) {
      setState(() => _isAppInactive = shouldHide);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _captureSub?.cancel();
    _screenshotSub?.cancel();
    _pageController.dispose();
    _pageCache.clear();
    _pdfBytes = null;
    final handle = _pdfHandle;
    _pdfHandle = null;
    if (handle != null) {
      unawaited(handle.close());
    }
    unawaited(_flushReadingProgress());
    final pendingLinkId = _pendingTempLinkId;
    _pendingTempLinkId = null;
    if (pendingLinkId != null && pendingLinkId.isNotEmpty) {
      unawaited(
        widget.authController
            .runAuthenticated(
              (token) => _readerClient.revokeTemporaryLink(
                accessToken: token,
                linkId: pendingLinkId,
              ),
            )
            .catchError((_) {}),
      );
    }
    unawaited(_screenSecurity.disableProtection());
    super.dispose();
  }

  Future<void> _closeCurrentHandle() async {
    _pageCache.clear();
    _loadingPages.clear();
    _pageErrors.clear();
    _reportedPages.clear();
    _pendingPagesToReport.clear();
    _sessionStartedAt = null;
    _pdfBytes = null;
    final old = _pdfHandle;
    _pdfHandle = null;
    if (old != null) {
      await old.close();
    }
  }

  Future<void> _loadDocument() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorCode = null;
      _errorMessage = null;
    });

    await _closeCurrentHandle();

    try {
      final session = await widget.authController.runAuthenticated(
        (token) => _readerClient.openSession(
          accessToken: token,
          documentId: widget.documentId,
        ),
      );
      if (!mounted) return;

      _pendingTempLinkId = session.temporaryLink?.linkId;
      Uint8List bytes;
      try {
        bytes = await widget.authController.runAuthenticated(
          (token) => _readerClient.fetchDocumentContent(
            accessToken: token,
            contentPath: session.effectiveContentPath,
          ),
        );
      } on AuthApiException catch (e) {
        if (!_refreshableTempLinkCodes.contains(e.code)) {
          rethrow;
        }
        final refreshed = await widget.authController.runAuthenticated(
          (token) => _readerClient.refreshTemporaryLink(
            accessToken: token,
            documentId: widget.documentId,
            sessionId: session.sessionId,
          ),
        );
        if (!mounted) return;
        _pendingTempLinkId = refreshed.linkId;
        bytes = await widget.authController.runAuthenticated(
          (token) => _readerClient.fetchDocumentContent(
            accessToken: token,
            contentPath: refreshed.path,
          ),
        );
      }
      _pendingTempLinkId = null;
      if (!mounted) return;

      final handle = await _pdfRenderer.open(
        bytes,
        expectedPageCount: session.document.pageCount,
      );
      if (!mounted) {
        await handle.close();
        return;
      }

      final totalPages = handle.pageCount > 0 ? handle.pageCount : session.document.pageCount;

      setState(() {
        _session = session;
        _pdfBytes = bytes;
        _pdfHandle = handle;
        _sessionStartedAt = DateTime.now();
        _pageCount = totalPages > 0 ? totalPages : 1;
        _currentPageIndex = 0;
        _isLoading = false;
      });

      _trackVisitedPage(0);
      unawaited(_ensurePageRendered(0));
      if (_pageCount > 1) {
        unawaited(_ensurePageRendered(1));
      }
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorCode = e.code;
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorCode = 'READER_LOAD_ERROR';
        _errorMessage = 'Impossible d’ouvrir le document PDF pour le moment.';
        _isLoading = false;
      });
    }
  }

  Future<void> _ensurePageRendered(int pageIndex) async {
    final handle = _pdfHandle;
    if (handle == null) return;
    if (pageIndex < 0 || pageIndex >= _pageCount) return;
    if (_pageCache.containsKey(pageIndex) || _loadingPages.contains(pageIndex)) return;

    _loadingPages.add(pageIndex);
    _pageErrors.remove(pageIndex);

    try {
      final rendered = await handle.renderPage(pageIndex, targetWidth: 1080);
      if (!mounted || _pdfHandle != handle) return;
      setState(() {
        _pageCache[pageIndex] = rendered;
        _evictFarPages(pageIndex);
      });
    } catch (_) {
      if (!mounted || _pdfHandle != handle) return;
      setState(() {
        _pageErrors[pageIndex] = 'Impossible d’afficher la page ${pageIndex + 1}.';
      });
    } finally {
      _loadingPages.remove(pageIndex);
    }
  }

  void _evictFarPages(int centerIndex) {
    final keysToRemove = _pageCache.keys
        .where((index) => (index - centerIndex).abs() > 2)
        .toList();
    for (final key in keysToRemove) {
      _pageCache.remove(key);
    }
  }

  void _goToPage(int targetIndex) {
    if (_pageCount <= 0) return;
    final clamped = targetIndex.clamp(0, _pageCount - 1);
    if (clamped == _currentPageIndex) return;
    if (_pageController.hasClients) {
      _pageController.animateToPage(
        clamped,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      );
    } else {
      setState(() => _currentPageIndex = clamped);
      unawaited(_ensurePageRendered(clamped));
    }
  }

  void _trackVisitedPage(int pageIndex) {
    final pageNumber = pageIndex + 1;
    if (pageNumber < 1) return;
    if (_reportedPages.contains(pageNumber)) return;
    _pendingPagesToReport.add(pageNumber);
    unawaited(_flushReadingProgress(lastPageNumber: pageNumber));
  }

  Future<void> _flushReadingProgress({int? lastPageNumber}) async {
    final session = _session;
    if (session == null || _pendingPagesToReport.isEmpty) return;

    final batch = _pendingPagesToReport.toList()..sort();
    _pendingPagesToReport.clear();
    _reportedPages.addAll(batch);

    final startedAt = _sessionStartedAt;
    final durationSeconds = startedAt != null
        ? DateTime.now().difference(startedAt).inSeconds.clamp(0, 7200)
        : 0;

    try {
      await widget.authController.runAuthenticated(
        (token) => _readerClient.recordReadingProgress(
          accessToken: token,
          documentId: widget.documentId,
          sessionId: session.sessionId,
          pageNumbers: batch,
          durationSeconds: durationSeconds,
          lastPageNumber: lastPageNumber ?? (_currentPageIndex + 1),
        ),
      );
    } catch (_) {
      // Ne bloque jamais la lecture en cas d'échec réseau transitoire
    }
  }

  void _onPageChanged(int index) {
    setState(() {
      _currentPageIndex = index;
    });
    _trackVisitedPage(index);
    unawaited(_ensurePageRendered(index));
    if (index + 1 < _pageCount) {
      unawaited(_ensurePageRendered(index + 1));
    }
    if (index - 1 >= 0) {
      unawaited(_ensurePageRendered(index - 1));
    }
  }

  Future<void> _openSubscriptionsAndReload() async {
    await Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => SubscriptionScreen(
          authController: widget.authController,
          subscriptionClient: _subscriptionClient,
        ),
      ),
    );
    if (mounted) {
      await _loadDocument();
    }
  }

  Future<void> _showJumpToPageSheet() async {
    if (_pageCount <= 1) return;
    final controller = TextEditingController(text: '${_currentPageIndex + 1}');
    String? validationError;

    final chosenPage = await showNrisaSheet<int>(
      context: context,
      title: 'Aller à la page',
      child: StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, sheetContext);
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              NrisaTextField(
                label: 'Numéro de page (1 à $_pageCount)',
                controller: controller,
                placeholder: 'Ex. 5',
                keyboardType: TextInputType.number,
              ),
              if (validationError != null) ...[
                const SizedBox(height: 8),
                Text(
                  validationError!,
                  style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
                ),
              ],
              const SizedBox(height: 16),
              NrisaButton(
                label: 'Afficher la page',
                onPressed: () {
                  final parsed = int.tryParse(controller.text.trim());
                  if (parsed == null || parsed < 1 || parsed > _pageCount) {
                    setSheetState(() {
                      validationError = 'Saisissez un numéro entre 1 et $_pageCount.';
                    });
                    return;
                  }
                  Navigator.of(sheetContext).pop(parsed - 1);
                },
              ),
            ],
          );
        },
      ),
    );

    controller.dispose();
    if (chosenPage != null && mounted) {
      _goToPage(chosenPage);
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = _session;
    final title = session?.document.title ?? widget.documentTitle ?? 'Lecteur protégé';
    final isSubscriptionBlocked =
        _errorCode != null && _subscriptionGateCodes.contains(_errorCode);
    final isVeiled = _isScreenCaptured || _isAppInactive;
    final isDark = CupertinoTheme.of(context).brightness == Brightness.dark;

    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final warning = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final separator = CupertinoDynamicColor.resolve(CupertinoColors.separator, context);

    return CupertinoPageScaffold(
      navigationBar: CupertinoNavigationBar(
        middle: Text(
          title,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        // Aucun bouton de téléchargement, de partage ou d'export dans la barre de navigation
        trailing: session != null && _pageCount > 1
            ? Semantics(
                button: true,
                label: 'Aller à une page précise',
                child: CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                  onPressed: _showJumpToPageSheet,
                  child: Text(
                    '${_currentPageIndex + 1}/$_pageCount',
                    style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                  ),
                ),
              )
            : null,
      ),
      child: SafeArea(
        child: _isLoading
            ? NrisaStateView(
                title: title,
                message: 'Préparation de la lecture sécurisée…',
                isLoading: true,
              )
            : isSubscriptionBlocked
                ? NrisaStateView(
                    title: _errorCode == 'SUBSCRIPTION_EXPIRED'
                        ? 'Abonnement expiré'
                        : 'Abonnement requis',
                    message: _errorMessage ??
                        'Un abonnement numérique actif est requis pour lire ce document.',
                    actionLabel: _errorCode == 'DIGITAL_SALES_DISABLED'
                        ? 'Réessayer'
                        : 'Voir les abonnements',
                    onAction: _errorCode == 'DIGITAL_SALES_DISABLED'
                        ? _loadDocument
                        : _openSubscriptionsAndReload,
                  )
                : _errorMessage != null || session == null || _pdfBytes == null
                    ? NrisaStateView(
                        title: _tempLinkSecurityCodes.contains(_errorCode)
                            ? (_errorCode == 'TEMP_LINK_EXPIRED' ||
                                    _errorCode == 'TEMP_LINK_EXHAUSTED'
                                ? 'Lien temporaire expiré'
                                : 'Accès sécurisé révoqué')
                            : 'Lecture indisponible',
                        message: _errorMessage ?? 'Impossible de charger ce document.',
                        actionLabel: 'Réessayer',
                        onAction: _loadDocument,
                      )
                    : Stack(
                        children: [
                          ExcludeSemantics(
                            excluding: isVeiled,
                            child: Offstage(
                              offstage: isVeiled,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  if (session.subscription.inGracePeriod)
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 16,
                                        vertical: 8,
                                      ),
                                      color: warning.withValues(alpha: 0.14),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Text(
                                              'Délai de grâce actif : régularisez votre abonnement pour éviter la coupure.',
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w500,
                                                color: primaryText,
                                              ),
                                            ),
                                          ),
                                          CupertinoButton(
                                            padding: const EdgeInsets.symmetric(horizontal: 8),
                                            minimumSize: const Size(
                                              NrisaTheme.minTouchTarget,
                                              36,
                                            ),
                                            onPressed: _openSubscriptionsAndReload,
                                            child: const Text(
                                              'Régulariser',
                                              style: TextStyle(
                                                fontSize: 13,
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  if (_screenshotAttemptDetected)
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 16,
                                        vertical: 8,
                                      ),
                                      color: danger.withValues(alpha: 0.14),
                                      child: Row(
                                        children: [
                                          Icon(CupertinoIcons.lock_shield, size: 16, color: danger),
                                          const SizedBox(width: 8),
                                          Expanded(
                                            child: Text(
                                              'Capture d’écran bloquée pour protéger les droits d’auteur.',
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w600,
                                                color: danger,
                                              ),
                                            ),
                                          ),
                                          CupertinoButton(
                                            padding: EdgeInsets.zero,
                                            minimumSize: const Size(32, 32),
                                            onPressed: () => setState(
                                              () => _screenshotAttemptDetected = false,
                                            ),
                                            child: Icon(
                                              CupertinoIcons.xmark,
                                              size: 16,
                                              color: secondaryText,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  Expanded(
                                    child: PageView.builder(
                                      controller: _pageController,
                                      itemCount: _pageCount,
                                      onPageChanged: _onPageChanged,
                                      itemBuilder: (context, index) {
                                        final page = _pageCache[index];
                                        final pageError = _pageErrors[index];
                                        if (page == null &&
                                            pageError == null &&
                                            !_loadingPages.contains(index)) {
                                          Future.microtask(() => _ensurePageRendered(index));
                                        }
                                        return _ReaderPageViewport(
                                          pageIndex: index,
                                          totalPages: _pageCount,
                                          renderedPage: page,
                                          pageError: pageError,
                                          watermark: session.watermark,
                                          onRetry: () => _ensurePageRendered(index),
                                          isDarkTheme: isDark,
                                        );
                                      },
                                    ),
                                  ),
                                  Container(
                                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
                                    decoration: BoxDecoration(
                                      color: surface,
                                      border: Border(
                                        top: BorderSide(color: separator, width: 0.5),
                                      ),
                                    ),
                                    child: Column(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        if (_pageCount > 1)
                                          Semantics(
                                            label:
                                                'Curseur de navigation, page ${_currentPageIndex + 1} sur $_pageCount',
                                            child: CupertinoSlider(
                                              value: (_currentPageIndex + 1).toDouble(),
                                              min: 1,
                                              max: _pageCount.toDouble(),
                                              divisions: _pageCount > 1 ? _pageCount - 1 : 1,
                                              onChanged: (value) {
                                                _goToPage(value.round() - 1);
                                              },
                                            ),
                                          ),
                                        Row(
                                          children: [
                                            Semantics(
                                              button: true,
                                              label: 'Page précédente',
                                              child: CupertinoButton(
                                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                                minimumSize: const Size(
                                                  NrisaTheme.minTouchTarget,
                                                  NrisaTheme.minTouchTarget,
                                                ),
                                                onPressed: _currentPageIndex > 0
                                                    ? () => _goToPage(_currentPageIndex - 1)
                                                    : null,
                                                child: const Icon(
                                                  CupertinoIcons.chevron_left,
                                                  size: 22,
                                                ),
                                              ),
                                            ),
                                            Expanded(
                                              child: GestureDetector(
                                                onTap: _pageCount > 1 ? _showJumpToPageSheet : null,
                                                child: Column(
                                                  mainAxisSize: MainAxisSize.min,
                                                  children: [
                                                    Text(
                                                      'Page ${_currentPageIndex + 1} / $_pageCount',
                                                      textAlign: TextAlign.center,
                                                      style: TextStyle(
                                                        fontSize: 15,
                                                        fontWeight: FontWeight.w600,
                                                        color: primaryText,
                                                      ),
                                                    ),
                                                    const SizedBox(height: 2),
                                                    Text(
                                                      'Lecture protégée · sans téléchargement',
                                                      textAlign: TextAlign.center,
                                                      style: TextStyle(
                                                        fontSize: 11,
                                                        color: secondaryText,
                                                      ),
                                                    ),
                                                  ],
                                                ),
                                              ),
                                            ),
                                            Semantics(
                                              button: true,
                                              label: 'Page suivante',
                                              child: CupertinoButton(
                                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                                minimumSize: const Size(
                                                  NrisaTheme.minTouchTarget,
                                                  NrisaTheme.minTouchTarget,
                                                ),
                                                onPressed: _currentPageIndex < _pageCount - 1
                                                    ? () => _goToPage(_currentPageIndex + 1)
                                                    : null,
                                                child: const Icon(
                                                  CupertinoIcons.chevron_right,
                                                  size: 22,
                                                ),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                          if (isVeiled)
                            Positioned.fill(
                              child: Container(
                                color: CupertinoDynamicColor.resolve(
                                  NrisaTheme.backgroundGrouped,
                                  context,
                                ),
                                padding: const EdgeInsets.all(24),
                                child: Center(
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(
                                        CupertinoIcons.lock_shield_fill,
                                        size: 48,
                                        color: danger,
                                      ),
                                      const SizedBox(height: 16),
                                      Text(
                                        _isScreenCaptured
                                            ? 'Capture d’écran bloquée'
                                            : 'Lecture protégée',
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          fontSize: 20,
                                          fontWeight: FontWeight.w700,
                                          color: primaryText,
                                        ),
                                      ),
                                      const SizedBox(height: 8),
                                      Text(
                                        _isScreenCaptured
                                            ? 'L’enregistrement ou la recopie d’écran est actif. Désactivez-le pour reprendre la lecture du document.'
                                            : 'Le contenu du document est masqué lorsque l’application est en arrière-plan.',
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          fontSize: 14,
                                          height: 1.4,
                                          color: secondaryText,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
      ),
    );
  }
}

class _ReaderPageViewport extends StatelessWidget {
  const _ReaderPageViewport({
    required this.pageIndex,
    required this.totalPages,
    required this.renderedPage,
    required this.pageError,
    required this.watermark,
    required this.onRetry,
    required this.isDarkTheme,
  });

  final int pageIndex;
  final int totalPages;
  final RenderedPdfPage? renderedPage;
  final String? pageError;
  final ReaderWatermark watermark;
  final VoidCallback onRetry;
  final bool isDarkTheme;

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(CupertinoColors.separator, context);

    if (pageError != null) {
      return NrisaStateView(
        title: 'Erreur de page',
        message: pageError!,
        actionLabel: 'Réessayer',
        onAction: onRetry,
      );
    }

    if (renderedPage == null) {
      return NrisaStateView(
        title: 'Page ${pageIndex + 1}',
        message: 'Affichage de la page…',
        isLoading: true,
      );
    }

    final page = renderedPage!;
    final aspectRatio = page.height > 0 ? page.width / page.height : 1 / 1.414;

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      child: Center(
        child: InteractiveViewer(
          minScale: 1.0,
          maxScale: 3.0,
          child: AspectRatio(
            aspectRatio: aspectRatio.clamp(0.45, 2.2),
            child: Container(
              decoration: BoxDecoration(
                color: page.hasRasterImage ? CupertinoColors.white : surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                border: Border.all(color: separator, width: 0.5),
              ),
              clipBehavior: Clip.antiAlias,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (page.hasRasterImage)
                    Image.memory(
                      page.pngBytes!,
                      fit: BoxFit.contain,
                      gaplessPlayback: true,
                      excludeFromSemantics: true,
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(
                            CupertinoIcons.doc_text,
                            size: 36,
                            color: secondaryText,
                          ),
                          const SizedBox(height: 12),
                          Text(
                            'Page ${pageIndex + 1} sur $totalPages',
                            style: TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w700,
                              color: primaryText,
                            ),
                          ),
                          if (page.fallbackText != null &&
                              page.fallbackText!.trim().isNotEmpty) ...[
                            const SizedBox(height: 10),
                            Text(
                              page.fallbackText!,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 14,
                                height: 1.45,
                                color: secondaryText,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  // Filigrane discret superposé en permanence (non désactivable)
                  ReaderWatermarkOverlay(
                    watermark: watermark,
                    pageNumber: pageIndex + 1,
                    totalPages: totalPages,
                    darkSurface: !page.hasRasterImage && isDarkTheme,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
