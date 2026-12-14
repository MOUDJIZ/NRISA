import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'delivery_address_api_client.dart';
import 'delivery_address_models.dart';
import 'device_location_service.dart';
import 'interactive_map_picker.dart';

/// Écran Adresse de livraison et choix de la position sur la carte (Étape 7.1).
/// Permet de choisir une adresse enregistrée ou d'en créer/modifier une nouvelle
/// avec repère interactif sur carte, géolocalisation GPS et validation serveur.
class DeliveryAddressScreen extends StatefulWidget {
  const DeliveryAddressScreen({
    super.key,
    required this.authController,
    this.addressClient,
    this.locationService,
    this.apiBaseUrl,
    this.selectionMode = true,
    this.documentTitle,
  });

  final AuthController authController;
  final DeliveryAddressApiClient? addressClient;
  final DeviceLocationService? locationService;
  final String? apiBaseUrl;
  final bool selectionMode;
  final String? documentTitle;

  @override
  State<DeliveryAddressScreen> createState() => _DeliveryAddressScreenState();
}

class _DeliveryAddressScreenState extends State<DeliveryAddressScreen> {
  late final DeliveryAddressApiClient _client =
      widget.addressClient ?? HttpDeliveryAddressApiClient(baseUrl: widget.apiBaseUrl);
  late final DeviceLocationService _locationService =
      widget.locationService ?? MethodChannelDeviceLocationService();

  bool _isLoading = true;
  String? _errorMessage;
  List<DeliveryAddress> _addresses = const [];
  DeliveryMapConfig? _mapConfig;
  String? _selectedAddressId;

  // Mode éditeur (création / modification)
  bool _isEditing = false;
  DeliveryAddress? _editingAddress;
  bool _isSaving = false;
  bool _isLocating = false;
  bool _isResolvingPin = false;
  String? _formError;
  String? _locationNotice;
  ResolvedMapPin? _resolvedPin;

  MapCoordinates _pinCoordinates = const MapCoordinates(latitude: 12.3714, longitude: -1.5197);
  bool _isDefaultDraft = true;

  final _labelController = TextEditingController();
  final _recipientNameController = TextEditingController();
  final _recipientPhoneController = TextEditingController();
  final _addressLineController = TextEditingController();
  final _landmarkController = TextEditingController();
  final _cityController = TextEditingController();
  final _instructionsController = TextEditingController();

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadAddresses);
  }

  @override
  void dispose() {
    _labelController.dispose();
    _recipientNameController.dispose();
    _recipientPhoneController.dispose();
    _addressLineController.dispose();
    _landmarkController.dispose();
    _cityController.dispose();
    _instructionsController.dispose();
    super.dispose();
  }

  Future<void> _loadAddresses() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final catalog = await widget.authController.runAuthenticated(
        (token) => _client.listAddresses(accessToken: token),
      );
      if (!mounted) return;

      String? selectedId = _selectedAddressId;
      if (selectedId == null || !catalog.addresses.any((a) => a.id == selectedId)) {
        final def = catalog.addresses.where((a) => a.isDefault).firstOrNull;
        selectedId = def?.id ?? catalog.addresses.firstOrNull?.id;
      }

      setState(() {
        _addresses = catalog.addresses;
        _mapConfig = catalog.mapConfig;
        _selectedAddressId = selectedId;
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
        _errorMessage = 'Impossible de charger vos adresses de livraison.';
        _isLoading = false;
      });
    }
  }

  void _openEditor({DeliveryAddress? address}) {
    final user = widget.authController.session?.user;
    final defaultCenter = _mapConfig?.defaultCenter ??
        const MapCoordinates(latitude: 12.3714, longitude: -1.5197);
    final defaultCity = _mapConfig?.defaultCity ?? 'Ouagadougou';

    _editingAddress = address;
    _formError = null;
    _locationNotice = null;
    _resolvedPin = null;

    if (address != null) {
      _labelController.text = address.label;
      _recipientNameController.text = address.recipientName;
      _recipientPhoneController.text = address.recipientPhone;
      _addressLineController.text = address.addressLine;
      _landmarkController.text = address.landmark ?? '';
      _cityController.text = address.city;
      _instructionsController.text = address.instructions ?? '';
      _pinCoordinates = address.coordinates;
      _isDefaultDraft = address.isDefault;
    } else {
      _labelController.text = _addresses.isEmpty ? 'Maison' : 'Bureau';
      _recipientNameController.text = user?.fullName ?? '';
      _recipientPhoneController.text = user?.phone ?? '';
      _addressLineController.text = '';
      _landmarkController.text = '';
      _cityController.text = defaultCity;
      _instructionsController.text = '';
      _pinCoordinates = defaultCenter;
      _isDefaultDraft = _addresses.isEmpty;
    }

    setState(() {
      _isEditing = true;
    });
    unawaited(_resolvePinCoordinates(_pinCoordinates, autofillIfEmpty: address == null));
  }

  Future<void> _resolvePinCoordinates(
    MapCoordinates coords, {
    bool autofillIfEmpty = false,
  }) async {
    if (!mounted) return;
    setState(() {
      _isResolvingPin = true;
    });
    try {
      final resolved = await widget.authController.runAuthenticated(
        (token) => _client.resolveMapPin(
          accessToken: token,
          latitude: coords.latitude,
          longitude: coords.longitude,
          countryCode: _mapConfig?.defaultCountryCode,
        ),
      );
      if (!mounted) return;
      setState(() {
        _resolvedPin = resolved;
        _isResolvingPin = false;
        if (autofillIfEmpty) {
          if (_cityController.text.trim().isEmpty && resolved.suggestedCity.isNotEmpty) {
            _cityController.text = resolved.suggestedCity;
          }
          if (_addressLineController.text.trim().isEmpty &&
              resolved.suggestedAddressLine.isNotEmpty) {
            _addressLineController.text = resolved.suggestedAddressLine;
          }
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isResolvingPin = false;
      });
    }
  }

  void _onMapCoordinatesChanged(MapCoordinates next) {
    setState(() {
      _pinCoordinates = next;
      _locationNotice = null;
    });
    unawaited(_resolvePinCoordinates(next, autofillIfEmpty: _addressLineController.text.trim().isEmpty));
  }

  Future<void> _locateCurrentPosition() async {
    if (_isLocating) return;
    setState(() {
      _isLocating = true;
      _locationNotice = null;
    });

    final result = await _locationService.getCurrentPosition();
    if (!mounted) return;

    if (result.hasLocation) {
      setState(() {
        _pinCoordinates = result.coordinates!;
        _isLocating = false;
        _locationNotice = 'Position GPS détectée et placée sur la carte.';
      });
      await _resolvePinCoordinates(result.coordinates!, autofillIfEmpty: true);
    } else {
      setState(() {
        _isLocating = false;
        _locationNotice = result.errorMessage ??
            'Position GPS indisponible. Touchez la carte pour choisir votre repère.';
      });
    }
  }

  void _applyPinSuggestion() {
    final resolved = _resolvedPin;
    if (resolved == null) return;
    setState(() {
      if (resolved.suggestedAddressLine.isNotEmpty) {
        _addressLineController.text = resolved.suggestedAddressLine;
      }
      if (resolved.suggestedCity.isNotEmpty) {
        _cityController.text = resolved.suggestedCity;
      }
      if (resolved.suggestedLandmark != null && resolved.suggestedLandmark!.isNotEmpty) {
        _landmarkController.text = resolved.suggestedLandmark!;
      }
    });
  }

  Future<void> _saveAddress() async {
    final label = _labelController.text.trim();
    final recipientName = _recipientNameController.text.trim();
    final recipientPhone = _recipientPhoneController.text.trim();
    final addressLine = _addressLineController.text.trim();
    final city = _cityController.text.trim();

    if (label.length < 2) {
      setState(() => _formError = 'Indiquez un libellé (ex. Maison, Bureau).');
      return;
    }
    if (recipientName.length < 2) {
      setState(() => _formError = 'Indiquez le nom complet du destinataire.');
      return;
    }
    if (recipientPhone.length < 8) {
      setState(() => _formError = 'Indiquez un numéro de téléphone joignable pour la livraison.');
      return;
    }
    if (addressLine.length < 5) {
      setState(() => _formError = 'Précisez l’adresse de livraison (au moins 5 caractères).');
      return;
    }
    if (city.length < 2) {
      setState(() => _formError = 'Indiquez la ville de livraison.');
      return;
    }

    setState(() {
      _isSaving = true;
      _formError = null;
    });

    final draft = DeliveryAddressDraft(
      label: label,
      recipientName: recipientName,
      recipientPhone: recipientPhone,
      addressLine: addressLine,
      landmark: _landmarkController.text.trim(),
      city: city,
      countryCode: _mapConfig?.defaultCountryCode ?? 'BF',
      latitude: _pinCoordinates.latitude,
      longitude: _pinCoordinates.longitude,
      instructions: _instructionsController.text.trim(),
      isDefault: _isDefaultDraft,
    );

    try {
      final saved = _editingAddress == null
          ? await widget.authController.runAuthenticated(
              (token) => _client.createAddress(accessToken: token, draft: draft),
            )
          : await widget.authController.runAuthenticated(
              (token) => _client.updateAddress(
                accessToken: token,
                addressId: _editingAddress!.id,
                draft: draft,
              ),
            );
      if (!mounted) return;

      setState(() {
        _isSaving = false;
        _isEditing = false;
        _editingAddress = null;
        _selectedAddressId = saved.id;
      });
      await _loadAddresses();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isSaving = false;
        _formError = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isSaving = false;
        _formError = 'Impossible d’enregistrer cette adresse pour le moment.';
      });
    }
  }

  Future<void> _setDefault(DeliveryAddress address) async {
    try {
      await widget.authController.runAuthenticated(
        (token) => _client.setDefaultAddress(accessToken: token, addressId: address.id),
      );
      if (!mounted) return;
      setState(() => _selectedAddressId = address.id);
      await _loadAddresses();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = e.message);
    }
  }

  Future<void> _deleteAddress(DeliveryAddress address) async {
    try {
      await widget.authController.runAuthenticated(
        (token) => _client.deleteAddress(accessToken: token, addressId: address.id),
      );
      if (!mounted) return;
      await _loadAddresses();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = e.message);
    }
  }

  void _confirmSelection() {
    final selected = _addresses.where((a) => a.id == _selectedAddressId).firstOrNull;
    if (selected == null) return;
    Navigator.of(context).pop(selected);
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);

    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: CupertinoNavigationBar(
        middle: Text(
          _isEditing
              ? (_editingAddress == null ? 'Nouvelle adresse' : 'Modifier l’adresse')
              : 'Adresse de livraison',
        ),
        leading: _isEditing
            ? CupertinoButton(
                padding: EdgeInsets.zero,
                minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                onPressed: _isSaving
                    ? null
                    : () => setState(() {
                          _isEditing = false;
                          _editingAddress = null;
                        }),
                child: const Text('Annuler'),
              )
            : null,
        trailing: !_isEditing && !_isLoading
            ? CupertinoButton(
                padding: EdgeInsets.zero,
                minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                onPressed: () => _openEditor(),
                child: const Icon(CupertinoIcons.add),
              )
            : null,
      ),
      child: SafeArea(
        child: _isLoading
            ? const Center(child: CupertinoActivityIndicator(radius: 14))
            : _errorMessage != null
                ? NrisaStateView(
                    title: 'Chargement impossible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _loadAddresses,
                  )
                : _isEditing
                    ? _buildEditor(context)
                    : _buildAddressList(context),
      ),
    );
  }

  Widget _buildAddressList(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    if (_addresses.isEmpty) {
      return NrisaStateView(
        title: 'Aucune adresse enregistrée',
        message:
            'Ajoutez votre adresse et placez votre position sur la carte pour la livraison de vos documents physiques.',
        actionLabel: 'Choisir sur la carte',
        onAction: () => _openEditor(),
      );
    }

    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
            children: [
              if (widget.documentTitle != null && widget.documentTitle!.isNotEmpty) ...[
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: surface,
                    borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                    border: Border.all(color: separator, width: 0.5),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'LIVRAISON POUR',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: secondaryText,
                          letterSpacing: 0.4,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        widget.documentTitle!,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: primaryText,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
              ],
              Text(
                'VOS ADRESSES ENREGISTRÉES',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: secondaryText,
                  letterSpacing: 0.4,
                ),
              ),
              const SizedBox(height: 8),
              ..._addresses.map((address) {
                final isSelected = address.id == _selectedAddressId;
                return Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: GestureDetector(
                    onTap: () => setState(() => _selectedAddressId = address.id),
                    child: Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: surface,
                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                        border: Border.all(
                          color: isSelected ? accent : separator,
                          width: isSelected ? 1.5 : 0.6,
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                isSelected
                                    ? CupertinoIcons.checkmark_circle_fill
                                    : CupertinoIcons.circle,
                                color: isSelected ? accent : secondaryText,
                                size: 22,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  address.label,
                                  style: TextStyle(
                                    fontSize: 16,
                                    fontWeight: FontWeight.w600,
                                    color: primaryText,
                                  ),
                                ),
                              ),
                              if (address.isDefault)
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: accent.withValues(alpha: 0.14),
                                    borderRadius: BorderRadius.circular(6),
                                  ),
                                  child: Text(
                                    'Par défaut',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w600,
                                      color: accent,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Text(
                            '${address.recipientName} · ${address.recipientPhone}',
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w500,
                              color: primaryText,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '${address.addressLine}, ${address.city}',
                            style: TextStyle(fontSize: 14, color: secondaryText),
                          ),
                          if (address.landmark != null && address.landmark!.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              'Repère : ${address.landmark}',
                              style: TextStyle(fontSize: 13, color: secondaryText),
                            ),
                          ],
                          const SizedBox(height: 4),
                          Text(
                            'Position : ${address.coordinates.formatted}',
                            style: TextStyle(fontSize: 12, color: secondaryText),
                          ),
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              CupertinoButton(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                                onPressed: () => _openEditor(address: address),
                                child: const Text('Modifier', style: TextStyle(fontSize: 13)),
                              ),
                              if (!address.isDefault)
                                CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                                  onPressed: () => _setDefault(address),
                                  child: const Text('Par défaut', style: TextStyle(fontSize: 13)),
                                ),
                              const Spacer(),
                              CupertinoButton(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                                onPressed: () => _deleteAddress(address),
                                child: Text(
                                  'Supprimer',
                                  style: TextStyle(fontSize: 13, color: danger),
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              }),
              const SizedBox(height: 6),
              NrisaButton(
                label: 'Ajouter une autre adresse',
                variant: NrisaButtonVariant.secondary,
                onPressed: () => _openEditor(),
              ),
            ],
          ),
        ),
        if (widget.selectionMode)
          Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
            decoration: BoxDecoration(
              color: surface,
              border: Border(top: BorderSide(color: separator, width: 0.5)),
            ),
            child: NrisaButton(
              label: 'Confirmer cette adresse',
              onPressed: _selectedAddressId != null ? _confirmSelection : null,
            ),
          ),
      ],
    );
  }

  Widget _buildEditor(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
      children: [
        Text(
          'POSITION SUR LA CARTE',
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: secondaryText,
            letterSpacing: 0.4,
          ),
        ),
        const SizedBox(height: 8),
        InteractiveMapPicker(
          coordinates: _pinCoordinates,
          onCoordinatesChanged: _onMapCoordinatesChanged,
          presetZones: _mapConfig?.presetZones ?? const [],
          onLocateMe: _locateCurrentPosition,
          isLocating: _isLocating,
        ),
        if (_locationNotice != null) ...[
          const SizedBox(height: 8),
          Text(
            _locationNotice!,
            style: TextStyle(fontSize: 13, color: accent),
          ),
        ],
        if (_resolvedPin != null || _isResolvingPin) ...[
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: surface,
              borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
              border: Border.all(color: separator, width: 0.5),
            ),
            child: _isResolvingPin
                ? Row(
                    children: [
                      const CupertinoActivityIndicator(radius: 9),
                      const SizedBox(width: 10),
                      Text(
                        'Validation de la position...',
                        style: TextStyle(fontSize: 13, color: secondaryText),
                      ),
                    ],
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _resolvedPin!.suggestedAddressLine,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: primaryText,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Frais de livraison estimés : ${_resolvedPin!.estimatedFeeAmount} XOF',
                        style: TextStyle(fontSize: 13, color: secondaryText),
                      ),
                      const SizedBox(height: 6),
                      CupertinoButton(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                        onPressed: _applyPinSuggestion,
                        child: Text(
                          'Remplir l’adresse depuis la carte',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: accent,
                          ),
                        ),
                      ),
                    ],
                  ),
          ),
        ],
        const SizedBox(height: 18),
        Text(
          'DÉTAILS DE LIVRAISON',
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: secondaryText,
            letterSpacing: 0.4,
          ),
        ),
        const SizedBox(height: 8),
        NrisaTextField(
          label: 'Libellé',
          placeholder: 'Ex. Maison, Bureau',
          controller: _labelController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Nom du destinataire',
          placeholder: 'Nom complet',
          controller: _recipientNameController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Téléphone du destinataire',
          placeholder: '+226 70 00 00 00',
          keyboardType: TextInputType.phone,
          controller: _recipientPhoneController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Adresse complète',
          placeholder: 'Quartier, rue, secteur, porte',
          controller: _addressLineController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Point de repère (optionnel)',
          placeholder: 'Ex. Face pharmacie, près du rond-point',
          controller: _landmarkController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Ville',
          placeholder: 'Ouagadougou',
          controller: _cityController,
        ),
        const SizedBox(height: 12),
        NrisaTextField(
          label: 'Instructions pour le livreur (optionnel)',
          placeholder: 'Ex. Appeler à l’arrivée au portail',
          controller: _instructionsController,
        ),
        const SizedBox(height: 14),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
            border: Border.all(color: separator, width: 0.5),
          ),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  'Définir comme adresse par défaut',
                  style: TextStyle(fontSize: 15, color: primaryText),
                ),
              ),
              CupertinoSwitch(
                value: _isDefaultDraft,
                onChanged: (v) => setState(() => _isDefaultDraft = v),
              ),
            ],
          ),
        ),
        if (_formError != null) ...[
          const SizedBox(height: 12),
          Text(
            _formError!,
            style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
          ),
        ],
        const SizedBox(height: 18),
        NrisaButton(
          label: _editingAddress == null ? 'Enregistrer l’adresse' : 'Mettre à jour l’adresse',
          isLoading: _isSaving,
          onPressed: _isSaving ? null : _saveAddress,
        ),
      ],
    );
  }
}
