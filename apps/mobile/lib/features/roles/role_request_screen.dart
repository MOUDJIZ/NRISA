import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'role_request_api_client.dart';
import 'role_request_models.dart';

class RoleRequestScreen extends StatefulWidget {
  const RoleRequestScreen({
    super.key,
    required this.role,
    required this.authController,
    required this.roleClient,
    required this.attachmentPicker,
  });

  final RoleRequestType role;
  final AuthController authController;
  final RoleRequestApiClient roleClient;
  final AttachmentPicker attachmentPicker;

  @override
  State<RoleRequestScreen> createState() => _RoleRequestScreenState();
}

class _RoleRequestScreenState extends State<RoleRequestScreen> {
  final _displayNameController = TextEditingController();
  final _activityController = TextEditingController();
  final _legalNameController = TextEditingController();
  final _idNumberController = TextEditingController();
  final _zoneController = TextEditingController();
  final _payoutPhoneController = TextEditingController();

  String _vehicleType = 'moto';
  bool _loading = true;
  bool _submitting = false;
  bool _uploading = false;
  String? _error;
  RoleRequirementsSnapshot? _snapshot;
  final Map<String, RoleRequestAttachment> _uploadedByDocType = {};

  @override
  void initState() {
    super.initState();
    final userPhone = widget.authController.currentUser?.phone;
    if (userPhone != null && userPhone.isNotEmpty) {
      _payoutPhoneController.text = userPhone;
    }
    _loadRequirements();
  }

  @override
  void dispose() {
    _displayNameController.dispose();
    _activityController.dispose();
    _legalNameController.dispose();
    _idNumberController.dispose();
    _zoneController.dispose();
    _payoutPhoneController.dispose();
    super.dispose();
  }

  Future<void> _loadRequirements() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final snap = await widget.authController.runAuthenticated(
        (token) => widget.roleClient.fetchRequirements(accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _snapshot = snap;
        _loading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Impossible de charger les conditions de demande.';
        _loading = false;
      });
    }
  }

  String _docTypeLabel(String docType) {
    return switch (docType) {
      'id_card' => "Pièce d'identité (CNIB / Passeport)",
      'driver_license' => 'Permis de conduire',
      'business_doc' => 'Justificatif vendeur (optionnel)',
      _ => docType,
    };
  }

  Future<void> _pickAndUpload(String docType) async {
    setState(() {
      _error = null;
    });
    final picked = await widget.attachmentPicker.pickDocument(docType: docType);
    if (picked == null) {
      return;
    }

    setState(() => _uploading = true);
    try {
      final stored = await widget.authController.runAuthenticated(
        (token) => widget.roleClient.uploadAttachment(
          accessToken: token,
          docType: docType,
          file: picked,
        ),
      );
      if (!mounted) return;
      setState(() {
        _uploadedByDocType[docType] = stored;
        _uploading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _uploading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = "Échec de l'envoi de la pièce justificative.";
        _uploading = false;
      });
    }
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    setState(() => _error = null);

    final Map<String, dynamic> payload;
    if (widget.role == RoleRequestType.seller) {
      if (_displayNameController.text.trim().length < 2) {
        setState(() => _error = 'Veuillez saisir le nom de votre profil vendeur.');
        return;
      }
      if (_activityController.text.trim().length < 10) {
        setState(() => _error = 'Veuillez décrire vos documents (10 caractères min.).');
        return;
      }
      payload = {
        'displayName': _displayNameController.text.trim(),
        'activityDescription': _activityController.text.trim(),
        'payoutPhone': _payoutPhoneController.text.trim(),
      };
    } else {
      if (_legalNameController.text.trim().length < 2) {
        setState(() => _error = 'Veuillez saisir votre nom légal complet.');
        return;
      }
      if (_idNumberController.text.trim().length < 4) {
        setState(() => _error = "Veuillez saisir le numéro de votre pièce d'identité.");
        return;
      }
      if (_zoneController.text.trim().length < 2) {
        setState(() => _error = 'Veuillez indiquer votre zone de livraison.');
        return;
      }
      final requiredDocs = _snapshot?.rules.requiredCourierDocs ?? const ['id_card', 'driver_license'];
      final missing = requiredDocs.where((d) => !_uploadedByDocType.containsKey(d)).toList();
      if (missing.isNotEmpty) {
        setState(
          () => _error = 'Veuillez joindre : ${missing.map(_docTypeLabel).join(', ')}.',
        );
        return;
      }
      payload = {
        'fullLegalName': _legalNameController.text.trim(),
        'idNumber': _idNumberController.text.trim(),
        'vehicleType': _vehicleType,
        'zone': _zoneController.text.trim(),
        'payoutPhone': _payoutPhoneController.text.trim(),
      };
    }

    setState(() => _submitting = true);
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.roleClient.submitRoleRequest(
          accessToken: token,
          role: widget.role,
          payload: payload,
          attachments: _uploadedByDocType.values.toList(),
        ),
      );
      if (!mounted) return;
      await _loadRequirements();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.message);
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  RoleRequestItem? _latestRequestForRole(RoleRequirementsSnapshot snap) {
    for (final req in snap.requests) {
      if (req.requestedRole == widget.role) return req;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final successColor = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final title = widget.role == RoleRequestType.seller ? 'Devenir vendeur' : 'Devenir livreur';

    final existing = _snapshot != null ? _latestRequestForRole(_snapshot!) : null;
    final alreadyActive =
        _snapshot?.activeRoles.contains(widget.role.wireValue) == true ||
        existing?.status == RoleRequestStatus.approved;
    final isPending = existing?.status == RoleRequestStatus.pending;
    final isSuspended = existing?.status == RoleRequestStatus.suspended;
    final isRejected = existing?.status == RoleRequestStatus.rejected;

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          CupertinoSliverNavigationBar(largeTitle: Text(title)),
          if (_loading)
            SliverFillRemaining(
              hasScrollBody: false,
              child: NrisaStateView(
                title: title,
                message: 'Chargement des conditions…',
                isLoading: true,
              ),
            )
          else if (_snapshot == null)
            SliverFillRemaining(
              hasScrollBody: false,
              child: NrisaStateView(
                title: 'Erreur de chargement',
                message: _error ?? 'Impossible de charger les informations.',
                actionLabel: 'Réessayer',
                onAction: _loadRequirements,
              ),
            )
          else
            SliverSafeArea(
              top: false,
              sliver: SliverPadding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                sliver: SliverToBoxAdapter(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 460),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (alreadyActive)
                            NrisaStateView(
                              title: 'Rôle ${widget.role.label.toLowerCase()} actif',
                              message:
                                  'Votre demande a été acceptée. Vous pouvez accéder aux fonctionnalités ${widget.role.label.toLowerCase()}.',
                            )
                          else if (isPending)
                            NrisaStateView(
                              title: 'Demande en attente',
                              message:
                                  'Votre dossier est en cours de vérification par notre équipe. Vous recevrez une notification dès sa validation.',
                            )
                          else if (isSuspended)
                            NrisaStateView(
                              title: 'Accès suspendu',
                              message: existing?.rejectionReason ??
                                  'Votre accès ${widget.role.label.toLowerCase()} est actuellement suspendu.',
                            )
                          else ...[
                            if (isRejected) ...[
                              Container(
                                padding: const EdgeInsets.all(14),
                                decoration: BoxDecoration(
                                  color: dangerColor.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                  border: Border.all(color: dangerColor.withValues(alpha: 0.4)),
                                ),
                                child: Text(
                                  'Demande précédente refusée : ${existing?.rejectionReason ?? "Motif non précisé"}. Vous pouvez soumettre un nouveau dossier.',
                                  style: TextStyle(fontSize: 14, color: dangerColor),
                                ),
                              ),
                              const SizedBox(height: 16),
                            ],
                            if (_error != null) ...[
                              Semantics(
                                liveRegion: true,
                                child: Container(
                                  padding: const EdgeInsets.all(14),
                                  decoration: BoxDecoration(
                                    color: dangerColor.withValues(alpha: 0.12),
                                    borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                    border: Border.all(color: dangerColor.withValues(alpha: 0.4)),
                                  ),
                                  child: Text(
                                    _error!,
                                    style: TextStyle(fontSize: 14, color: dangerColor),
                                  ),
                                ),
                              ),
                              const SizedBox(height: 16),
                            ],
                            Container(
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  if (widget.role == RoleRequestType.seller) ...[
                                    NrisaTextField(
                                      label: 'Nom de boutique ou auteur',
                                      controller: _displayNameController,
                                      placeholder: 'Éditions Faso',
                                    ),
                                    const SizedBox(height: 14),
                                    NrisaTextField(
                                      label: 'Description des documents vendus',
                                      controller: _activityController,
                                      placeholder: 'Manuels scolaires, guides juridiques…',
                                    ),
                                  ] else ...[
                                    NrisaTextField(
                                      label: 'Nom légal complet',
                                      controller: _legalNameController,
                                      placeholder: 'Moussa Kaboré',
                                    ),
                                    const SizedBox(height: 14),
                                    NrisaTextField(
                                      label: "Numéro de pièce d'identité",
                                      controller: _idNumberController,
                                      placeholder: 'B12345678',
                                    ),
                                    const SizedBox(height: 14),
                                    Text(
                                      'Véhicule',
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600,
                                        color: secondaryText,
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                    CupertinoSlidingSegmentedControl<String>(
                                      groupValue: _vehicleType,
                                      children: const {
                                        'moto': Text('Moto'),
                                        'velo': Text('Vélo'),
                                        'voiture': Text('Voiture'),
                                      },
                                      onValueChanged: (value) {
                                        if (value != null) {
                                          setState(() => _vehicleType = value);
                                        }
                                      },
                                    ),
                                    const SizedBox(height: 14),
                                    NrisaTextField(
                                      label: 'Zone de livraison',
                                      controller: _zoneController,
                                      placeholder: 'Ouagadougou',
                                    ),
                                  ],
                                  const SizedBox(height: 14),
                                  NrisaTextField(
                                    label: 'Téléphone Mobile Money (retraits)',
                                    controller: _payoutPhoneController,
                                    placeholder: '+22670000001',
                                    keyboardType: TextInputType.phone,
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 16),
                            Container(
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Text(
                                    widget.role == RoleRequestType.courier
                                        ? 'PIÈCES JUSTIFICATIVES OBLIGATOIRES (CHIFFRÉES)'
                                        : 'PIÈCE JUSTIFICATIVE (OPTIONNELLE)',
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: secondaryText,
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  for (final docType in widget.role == RoleRequestType.courier
                                      ? _snapshot!.rules.requiredCourierDocs
                                      : const ['business_doc']) ...[
                                    Padding(
                                      padding: const EdgeInsets.symmetric(vertical: 6),
                                      child: Row(
                                        children: [
                                          Expanded(
                                            child: Column(
                                              crossAxisAlignment: CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  _docTypeLabel(docType),
                                                  style: const TextStyle(
                                                    fontSize: 15,
                                                    fontWeight: FontWeight.w500,
                                                  ),
                                                ),
                                                const SizedBox(height: 2),
                                                Text(
                                                  _uploadedByDocType.containsKey(docType)
                                                      ? '${_uploadedByDocType[docType]!.fileName} (chiffré)'
                                                      : 'Format JPEG, PNG ou PDF (5 Mo max)',
                                                  style: TextStyle(
                                                    fontSize: 12,
                                                    color: _uploadedByDocType.containsKey(docType)
                                                        ? successColor
                                                        : secondaryText,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          CupertinoButton(
                                            padding: const EdgeInsets.symmetric(horizontal: 12),
                                            minimumSize: const Size(
                                              NrisaTheme.minTouchTarget,
                                              NrisaTheme.minTouchTarget,
                                            ),
                                            onPressed: (_uploading || _submitting)
                                                ? null
                                                : () => _pickAndUpload(docType),
                                            child: Text(
                                              _uploadedByDocType.containsKey(docType)
                                                  ? 'Remplacer'
                                                  : 'Joindre',
                                              style: TextStyle(
                                                fontSize: 14,
                                                fontWeight: FontWeight.w600,
                                                color: accent,
                                              ),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                            const SizedBox(height: 20),
                            NrisaButton(
                              label: 'Envoyer ma demande',
                              isLoading: _submitting || _uploading,
                              onPressed: (_submitting || _uploading) ? null : _submit,
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
