import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'delivery_chat_api_client.dart';
import 'delivery_chat_models.dart';

/// Messagerie intégrée et appel direct entre client, livreur et vendeur (Étape 8.5).
class DeliveryChatScreen extends StatefulWidget {
  const DeliveryChatScreen({
    super.key,
    required this.deliveryId,
    required this.authController,
    this.chatClient,
    this.dialerService,
    this.apiBaseUrl,
  });

  final String deliveryId;
  final AuthController authController;
  final DeliveryChatApiClient? chatClient;
  final PhoneDialerService? dialerService;
  final String? apiBaseUrl;

  @override
  State<DeliveryChatScreen> createState() => _DeliveryChatScreenState();
}

class _DeliveryChatScreenState extends State<DeliveryChatScreen> {
  late final DeliveryChatApiClient _client =
      widget.chatClient ?? HttpDeliveryChatApiClient(baseUrl: widget.apiBaseUrl);
  late final PhoneDialerService _dialer =
      widget.dialerService ?? MethodChannelPhoneDialerService();

  final TextEditingController _inputController = TextEditingController();
  bool _isLoading = true;
  bool _isSending = false;
  String? _errorMessage;
  String? _noticeMessage;
  DeliveryChatThread? _thread;

  static const _quickReplies = [
    'J’arrive dans 5 minutes',
    'Je suis devant le portail',
    'Merci, bien reçu !',
  ];

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  @override
  void dispose() {
    _inputController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final thread = await widget.authController.runAuthenticated(
        (token) => _client.getThread(
          accessToken: token,
          deliveryId: widget.deliveryId,
        ),
      );
      if (!mounted) return;
      setState(() {
        _thread = thread;
        _isLoading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger la messagerie de la livraison.';
        _isLoading = false;
      });
    }
  }

  Future<void> _send(String text, {String messageType = 'text'}) async {
    final trimmed = text.trim();
    if (trimmed.isEmpty || _isSending) return;

    setState(() {
      _isSending = true;
      _noticeMessage = null;
    });

    try {
      final msg = await widget.authController.runAuthenticated(
        (token) => _client.sendMessage(
          accessToken: token,
          deliveryId: widget.deliveryId,
          body: trimmed,
          messageType: messageType,
        ),
      );
      if (!mounted) return;
      if (messageType == 'text') _inputController.clear();
      setState(() {
        if (_thread != null) {
          _thread = DeliveryChatThread(
            deliveryId: _thread!.deliveryId,
            orderId: _thread!.orderId,
            deliveryStatus: _thread!.deliveryStatus,
            messagingActive: _thread!.messagingActive,
            viewerRole: _thread!.viewerRole,
            contacts: _thread!.contacts,
            messages: [..._thread!.messages, msg],
          );
        }
        _isSending = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isSending = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isSending = false;
        _noticeMessage = 'Impossible d’envoyer le message.';
      });
    }
  }

  Future<void> _callContact(DeliveryContact contact) async {
    if (!contact.canCall || _isSending) return;
    setState(() {
      _isSending = true;
      _noticeMessage = null;
    });

    try {
      final call = await widget.authController.runAuthenticated(
        (token) => _client.initiateCall(
          accessToken: token,
          deliveryId: widget.deliveryId,
          targetRole: contact.role,
        ),
      );
      await _dialer.dial(call.dialUri);
      if (!mounted) return;
      setState(() {
        if (_thread != null) {
          _thread = DeliveryChatThread(
            deliveryId: _thread!.deliveryId,
            orderId: _thread!.orderId,
            deliveryStatus: _thread!.deliveryStatus,
            messagingActive: _thread!.messagingActive,
            viewerRole: _thread!.viewerRole,
            contacts: _thread!.contacts,
            messages: [..._thread!.messages, call.message],
          );
        }
        _isSending = false;
        _noticeMessage = 'Appel lancé vers ${call.targetName} (${call.phone}).';
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isSending = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isSending = false;
        _noticeMessage = 'Impossible de lancer l’appel.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final thread = _thread;

    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Messagerie & Appel'),
        trailing: CupertinoButton(
          padding: EdgeInsets.zero,
          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
          onPressed: _isLoading ? null : _load,
          child: const Icon(CupertinoIcons.refresh, size: 20),
        ),
      ),
      child: SafeArea(
        child: _isLoading && thread == null
            ? const Center(child: CupertinoActivityIndicator(radius: 14))
            : _errorMessage != null && thread == null
                ? NrisaStateView(
                    title: 'Messagerie indisponible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _load,
                  )
                : thread == null
                    ? const SizedBox.shrink()
                    : Column(
                        children: [
                          if (thread.contacts.isNotEmpty)
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                              decoration: BoxDecoration(
                                color: surface,
                                border: Border(
                                  bottom: BorderSide(color: separator, width: 0.5),
                                ),
                              ),
                              child: Wrap(
                                spacing: 8,
                                runSpacing: 8,
                                children: thread.contacts.map((contact) {
                                  return CupertinoButton(
                                    key: Key('nrisa_call_${contact.role}'),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 12,
                                      vertical: 8,
                                    ),
                                    minimumSize: const Size(
                                      NrisaTheme.minTouchTarget,
                                      NrisaTheme.minTouchTarget,
                                    ),
                                    color: contact.canCall
                                        ? accent.withValues(alpha: 0.14)
                                        : separator.withValues(alpha: 0.25),
                                    borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                    onPressed:
                                        contact.canCall ? () => _callContact(contact) : null,
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          CupertinoIcons.phone_fill,
                                          size: 15,
                                          color: contact.canCall ? accent : secondaryText,
                                        ),
                                        const SizedBox(width: 6),
                                        Text(
                                          '${contact.roleLabel} · ${contact.fullName}',
                                          style: TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600,
                                            color: contact.canCall ? accent : secondaryText,
                                          ),
                                        ),
                                      ],
                                    ),
                                  );
                                }).toList(),
                              ),
                            ),
                          if (_noticeMessage != null)
                            Padding(
                              padding: const EdgeInsets.fromLTRB(14, 8, 14, 0),
                              child: Text(
                                _noticeMessage!,
                                key: const Key('nrisa_chat_notice'),
                                style: TextStyle(fontSize: 13, color: accent),
                              ),
                            ),
                          Expanded(
                            child: thread.messages.isEmpty
                                ? Center(
                                    child: Padding(
                                      padding: const EdgeInsets.all(24),
                                      child: Text(
                                        'Aucun message pour le moment. Coordonnez facilement la récupération ou la remise du colis ici.',
                                        textAlign: TextAlign.center,
                                        style: TextStyle(fontSize: 14, color: secondaryText),
                                      ),
                                    ),
                                  )
                                : ListView.builder(
                                    padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                                    itemCount: thread.messages.length,
                                    itemBuilder: (context, index) {
                                      final msg = thread.messages[index];
                                      if (msg.messageType == 'call_attempt' ||
                                          msg.messageType == 'system') {
                                        return Padding(
                                          padding: const EdgeInsets.symmetric(vertical: 6),
                                          child: Center(
                                            child: Text(
                                              msg.body,
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontStyle: FontStyle.italic,
                                                color: secondaryText,
                                              ),
                                            ),
                                          ),
                                        );
                                      }
                                      return Align(
                                        alignment: msg.isMine
                                            ? Alignment.centerRight
                                            : Alignment.centerLeft,
                                        child: Container(
                                          margin: const EdgeInsets.only(bottom: 10),
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 12,
                                            vertical: 9,
                                          ),
                                          constraints: const BoxConstraints(maxWidth: 280),
                                          decoration: BoxDecoration(
                                            color: msg.isMine ? accent : surface,
                                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                            border: msg.isMine
                                                ? null
                                                : Border.all(color: separator, width: 0.5),
                                          ),
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              if (!msg.isMine) ...[
                                                Text(
                                                  '${msg.senderName} (${msg.senderRoleLabel})',
                                                  style: TextStyle(
                                                    fontSize: 11,
                                                    fontWeight: FontWeight.w600,
                                                    color: secondaryText,
                                                  ),
                                                ),
                                                const SizedBox(height: 3),
                                              ],
                                              Text(
                                                msg.body,
                                                style: TextStyle(
                                                  fontSize: 14,
                                                  color: msg.isMine
                                                      ? CupertinoColors.white
                                                      : primaryText,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                          ),
                          if (thread.messagingActive) ...[
                            SizedBox(
                              height: 38,
                              child: ListView.separated(
                                padding: const EdgeInsets.symmetric(horizontal: 12),
                                scrollDirection: Axis.horizontal,
                                itemBuilder: (_, i) => CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                                  minimumSize: const Size(36, 36),
                                  color: surface,
                                  borderRadius: BorderRadius.circular(18),
                                  onPressed: _isSending
                                      ? null
                                      : () => _send(
                                            _quickReplies[i],
                                            messageType: 'quick_reply',
                                          ),
                                  child: Text(
                                    _quickReplies[i],
                                    style: TextStyle(fontSize: 12, color: primaryText),
                                  ),
                                ),
                                separatorBuilder: (_, _) => const SizedBox(width: 8),
                                itemCount: _quickReplies.length,
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
                              decoration: BoxDecoration(
                                color: surface,
                                border: Border(
                                  top: BorderSide(color: separator, width: 0.5),
                                ),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: CupertinoTextField(
                                      key: const Key('nrisa_chat_input'),
                                      controller: _inputController,
                                      placeholder: 'Écrire un message…',
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 12,
                                        vertical: 10,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  CupertinoButton.filled(
                                    key: const Key('nrisa_chat_send_button'),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 14,
                                      vertical: 10,
                                    ),
                                    minimumSize: const Size(
                                      NrisaTheme.minTouchTarget,
                                      NrisaTheme.minTouchTarget,
                                    ),
                                    onPressed: _isSending
                                        ? null
                                        : () => _send(_inputController.text),
                                    child: const Icon(
                                      CupertinoIcons.arrow_up,
                                      size: 18,
                                      color: CupertinoColors.white,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ] else
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.all(14),
                              color: surface,
                              child: Text(
                                'La messagerie et les appels sont clôturés car cette livraison est terminée.',
                                key: const Key('nrisa_chat_closed_banner'),
                                textAlign: TextAlign.center,
                                style: TextStyle(fontSize: 13, color: secondaryText),
                              ),
                            ),
                        ],
                      ),
      ),
    );
  }
}
