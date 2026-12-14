import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../catalog/catalog_models.dart';
import 'seller_document_api_client.dart';
import 'seller_document_models.dart';

class SellerDocumentEditorScreen extends StatefulWidget {
  const SellerDocumentEditorScreen({
    super.key,
    required this.authController,
    required this.sellerClient,
    required this.coverPicker,
    required this.digitalFilePicker,
    required this.config,
    this.existingDocument,
  });

  final AuthController authController;
  final SellerDocumentApiClient sellerClient;
  final CoverImagePicker coverPicker;
  final DigitalFilePicker digitalFilePicker;
  final SellerPublishingConfig config;
  final SellerDocumentItem? existingDocument;

  @override
  State<SellerDocumentEditorScreen> createState() => _SellerDocumentEditorScreenState();
}

class _SellerDocumentEditorScreenState extends State<SellerDocumentEditorScreen> {
  late final TextEditingController _titleController;
  late final TextEditingController _shortSummaryController;
  late final TextEditingController _fullDescriptionController;
  late final TextEditingController _priceController;
  late final TextEditingController _stockController;

  late CatalogDocumentType _docType;
  late String _selectedCategoryId;
  late String _selectedCountryCode;
  late bool _rightsCertified;
  PickedCoverImage? _pendingCover;
  PickedDigitalFile? _pendingDigitalFile;
  SellerDigitalFileInfo? _existingDigitalFile;
  bool _isSaving = false;
  String? _errorMessage;

  bool get _isEditing => widget.existingDocument != null;

  @override
  void initState() {
    super.initState();
    final doc = widget.existingDocument;
    _titleController = TextEditingController(text: doc?.title ?? '');
    _shortSummaryController = TextEditingController(text: doc?.shortSummary ?? '');
    _fullDescriptionController = TextEditingController(text: doc?.fullDescription ?? '');
    _priceController = TextEditingController(
      text: doc != null ? doc.priceAmount.toString() : '',
    );
    _stockController = TextEditingController(
      text: doc != null ? doc.stockQuantity.toString() : '1',
    );

    if (doc != null) {
      _docType = doc.docType;
    } else if (widget.config.allowPhysical) {
      _docType = CatalogDocumentType.physical;
    } else {
      _docType = CatalogDocumentType.digital;
    }

    _selectedCategoryId = doc?.category.id ??
        (widget.config.categories.isNotEmpty ? widget.config.categories.first.id : '');
    _selectedCountryCode = doc?.countryCode ??
        (widget.config.countries.isNotEmpty ? widget.config.countries.first.code : 'BF');
    _rightsCertified = doc?.rightsCertified ?? false;
    _existingDigitalFile = doc?.digitalFile;
  }

  @override
  void dispose() {
    _titleController.dispose();
    _shortSummaryController.dispose();
    _fullDescriptionController.dispose();
    _priceController.dispose();
    _stockController.dispose();
    super.dispose();
  }

  String get _selectedCategoryName {
    for (final cat in widget.config.categories) {
      if (cat.id == _selectedCategoryId || cat.slug == _selectedCategoryId) {
        return cat.name;
      }
    }
    return 'Sélectionner une catégorie';
  }

  String get _selectedCurrency {
    for (final country in widget.config.countries) {
      if (country.code == _selectedCountryCode) {
        return country.currency;
      }
    }
    return 'XOF';
  }

  Future<void> _pickCover() async {
    setState(() => _errorMessage = null);
    try {
      final picked = await widget.coverPicker.pickCoverImage();
      if (picked == null || !mounted) return;
      if (picked.bytes.length > widget.config.maxCoverSizeBytes) {
        setState(() {
          _errorMessage = 'La couverture dépasse la taille maximale autorisée (3 Mo).';
        });
        return;
      }
      setState(() => _pendingCover = picked);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = e.message);
    }
  }

  Future<void> _pickDigitalPdf() async {
    setState(() => _errorMessage = null);
    try {
      final picked = await widget.digitalFilePicker.pickPdfFile();
      if (picked == null || !mounted) return;
      if (picked.bytes.isEmpty) {
        setState(() => _errorMessage = 'Le fichier PDF sélectionné est vide.');
        return;
      }
      if (picked.bytes.length > widget.config.maxDigitalFileSizeBytes) {
        setState(() {
          _errorMessage =
              'Le fichier PDF dépasse la taille maximale autorisée (${formatBytesLabel(widget.config.maxDigitalFileSizeBytes)}).';
        });
        return;
      }
      if (!picked.hasPdfMagicHeader) {
        setState(() {
          _errorMessage = 'Seuls les fichiers PDF valides sont acceptés.';
        });
        return;
      }
      setState(() => _pendingDigitalFile = picked);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = e.message);
    }
  }

  Future<void> _deleteExistingDigitalPdf() async {
    final doc = widget.existingDocument;
    if (doc == null || _existingDigitalFile == null) return;

    setState(() {
      _isSaving = true;
      _errorMessage = null;
    });
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.sellerClient.deleteDigitalFile(
          accessToken: token,
          documentId: doc.id,
        ),
      );
      if (!mounted) return;
      setState(() {
        _existingDigitalFile = null;
        _isSaving = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isSaving = false;
      });
    }
  }

  Future<void> _selectCategory() async {
    final chosen = await showNrisaSheet<String>(
      context: context,
      title: 'Catégorie',
      child: Builder(
        builder: (sheetCtx) {
          final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, sheetCtx);
          final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, sheetCtx);
          return ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 340),
            child: ListView(
              shrinkWrap: true,
              children: [
                for (final cat in widget.config.categories)
                  CupertinoButton(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    minimumSize: const Size(
                      NrisaTheme.minTouchTarget,
                      NrisaTheme.minTouchTarget,
                    ),
                    onPressed: () => Navigator.of(sheetCtx).pop(cat.id),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            cat.name,
                            style: TextStyle(fontSize: 15, color: primary),
                          ),
                        ),
                        if (cat.id == _selectedCategoryId)
                          Icon(CupertinoIcons.check_mark, size: 18, color: accent),
                      ],
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
    if (chosen != null && mounted) {
      setState(() => _selectedCategoryId = chosen);
    }
  }

  String? _validateForm() {
    if (_titleController.text.trim().length < 3) {
      return 'Le titre doit contenir au moins 3 caractères.';
    }
    if (_selectedCategoryId.isEmpty) {
      return 'Veuillez sélectionner une catégorie.';
    }
    if (_shortSummaryController.text.trim().length < 10) {
      return 'Le résumé court doit contenir au moins 10 caractères.';
    }
    if (_fullDescriptionController.text.trim().length < 20) {
      return 'La description complète doit contenir au moins 20 caractères.';
    }
    final price = int.tryParse(_priceController.text.trim());
    if (price == null || price < 0) {
      return 'Veuillez saisir un prix valide en $_selectedCurrency.';
    }
    if (_docType == CatalogDocumentType.physical) {
      final stock = int.tryParse(_stockController.text.trim());
      if (stock == null || stock < 0) {
        return 'Veuillez saisir un stock valide (entier positif ou nul).';
      }
    }
    if (!_rightsCertified) {
      return "Vous devez certifier détenir les droits d'auteur sur ce document.";
    }
    return null;
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    final validationError = _validateForm();
    if (validationError != null) {
      setState(() => _errorMessage = validationError);
      return;
    }

    setState(() {
      _isSaving = true;
      _errorMessage = null;
    });

    final draft = SellerDocumentDraft(
      title: _titleController.text.trim(),
      shortSummary: _shortSummaryController.text.trim(),
      fullDescription: _fullDescriptionController.text.trim(),
      categoryId: _selectedCategoryId,
      docType: _docType,
      priceAmount: int.parse(_priceController.text.trim()),
      countryCode: _selectedCountryCode,
      stockQuantity:
          _docType == CatalogDocumentType.physical ? int.parse(_stockController.text.trim()) : 0,
      rightsCertified: _rightsCertified,
    );

    try {
      var saved = await widget.authController.runAuthenticated((token) {
        if (_isEditing) {
          return widget.sellerClient.updateDocument(
            accessToken: token,
            documentId: widget.existingDocument!.id,
            draft: draft,
          );
        }
        return widget.sellerClient.createDocument(accessToken: token, draft: draft);
      });

      if (_pendingCover != null) {
        saved = await widget.authController.runAuthenticated(
          (token) => widget.sellerClient.uploadCover(
            accessToken: token,
            documentId: saved.id,
            image: _pendingCover!,
          ),
        );
      }

      if (_docType == CatalogDocumentType.digital && _pendingDigitalFile != null) {
        saved = await widget.authController.runAuthenticated(
          (token) => widget.sellerClient.uploadDigitalFile(
            accessToken: token,
            documentId: saved.id,
            file: _pendingDigitalFile!,
          ),
        );
      }

      if (!mounted) return;
      Navigator.of(context).pop(saved);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isSaving = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = "Impossible d'enregistrer le document pour le moment.";
        _isSaving = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final canSwitchType = widget.config.allowPhysical && widget.config.allowDigital;
    final hasCover = _pendingCover != null || widget.existingDocument?.hasCover == true;

    return CupertinoPageScaffold(
      navigationBar: CupertinoNavigationBar(
        middle: Text(_isEditing ? 'Modifier le document' : 'Nouveau document'),
      ),
      child: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            if (widget.existingDocument?.validationStatus == SellerDocumentStatus.rejected &&
                widget.existingDocument?.rejectionReason != null) ...[
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: danger.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                  border: Border.all(color: danger.withValues(alpha: 0.4)),
                ),
                child: Text(
                  'Motif du refus : ${widget.existingDocument!.rejectionReason!}',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: danger),
                ),
              ),
              const SizedBox(height: 14),
            ],
            if (_errorMessage != null) ...[
              Semantics(
                liveRegion: true,
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: danger.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                    border: Border.all(color: danger.withValues(alpha: 0.4)),
                  ),
                  child: Text(
                    _errorMessage!,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: danger),
                  ),
                ),
              ),
              const SizedBox(height: 14),
            ],
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Row(
                children: [
                  Container(
                    width: 64,
                    height: 86,
                    decoration: BoxDecoration(
                      color: CupertinoDynamicColor.resolve(
                        CupertinoColors.tertiarySystemFill,
                        context,
                      ),
                      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                    ),
                    clipBehavior: Clip.antiAlias,
                    alignment: Alignment.center,
                    child: _pendingCover != null
                        ? Image.memory(
                            _pendingCover!.bytes,
                            width: 64,
                            height: 86,
                            fit: BoxFit.cover,
                            errorBuilder: (context, error, stackTrace) => Icon(
                              CupertinoIcons.photo,
                              color: secondary,
                            ),
                          )
                        : Icon(
                            hasCover ? CupertinoIcons.photo : CupertinoIcons.book,
                            color: hasCover ? accent : secondary,
                          ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Couverture',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: primary,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          _pendingCover != null
                              ? _pendingCover!.fileName
                              : (hasCover
                                  ? 'Couverture enregistrée'
                                  : 'JPEG, PNG ou WebP · 3 Mo max'),
                          style: TextStyle(
                            fontSize: 13,
                            color: _pendingCover != null ? success : secondary,
                          ),
                        ),
                        const SizedBox(height: 8),
                        CupertinoButton(
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(
                            NrisaTheme.minTouchTarget,
                            NrisaTheme.minTouchTarget,
                          ),
                          onPressed: _isSaving ? null : _pickCover,
                          child: Text(
                            hasCover ? 'Changer la couverture' : 'Choisir une couverture',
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
                    'Format du document',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondary),
                  ),
                  const SizedBox(height: 8),
                  if (canSwitchType)
                    CupertinoSlidingSegmentedControl<CatalogDocumentType>(
                      groupValue: _docType,
                      children: const {
                        CatalogDocumentType.physical: Padding(
                          padding: EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                          child: Text('Physique'),
                        ),
                        CatalogDocumentType.digital: Padding(
                          padding: EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                          child: Text('Numérique'),
                        ),
                      },
                      onValueChanged: (value) {
                        if (value != null && !_isSaving) {
                          setState(() => _docType = value);
                        }
                      },
                    )
                  else
                    Text(
                      _docType.label,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: primary),
                    ),
                  const SizedBox(height: 16),
                  NrisaTextField(
                    label: 'Titre du document',
                    controller: _titleController,
                    placeholder: 'Ex. Guide pratique du droit OHADA',
                  ),
                  const SizedBox(height: 14),
                  Text(
                    'Catégorie',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondary),
                  ),
                  const SizedBox(height: 6),
                  CupertinoButton(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                    color: CupertinoDynamicColor.resolve(
                      CupertinoColors.tertiarySystemFill,
                      context,
                    ),
                    borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                    onPressed: _isSaving ? null : _selectCategory,
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            _selectedCategoryName,
                            style: TextStyle(fontSize: 15, color: primary),
                          ),
                        ),
                        Icon(CupertinoIcons.chevron_down, size: 16, color: secondary),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  NrisaTextField(
                    label: 'Résumé court (visible aux visiteurs)',
                    controller: _shortSummaryController,
                    placeholder: 'Résumé concis en quelques phrases',
                  ),
                  const SizedBox(height: 14),
                  NrisaTextField(
                    label: 'Description complète',
                    controller: _fullDescriptionController,
                    placeholder: 'Table des matières, public visé, détails utiles',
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
                  NrisaTextField(
                    label: 'Prix ($_selectedCurrency)',
                    controller: _priceController,
                    placeholder: 'Ex. 3500',
                    keyboardType: TextInputType.number,
                  ),
                  const SizedBox(height: 14),
                  if (_docType == CatalogDocumentType.physical)
                    NrisaTextField(
                      label: 'Stock disponible',
                      controller: _stockController,
                      placeholder: 'Ex. 10',
                      keyboardType: TextInputType.number,
                    )
                  else
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: CupertinoDynamicColor.resolve(
                          CupertinoColors.tertiarySystemFill,
                          context,
                        ),
                        borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            'Fichier numérique (PDF privé R2)',
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w600,
                              color: primary,
                            ),
                          ),
                          const SizedBox(height: 6),
                          if (_pendingDigitalFile != null)
                            Text(
                              'Sélectionné : ${_pendingDigitalFile!.fileName} (${_pendingDigitalFile!.formattedSize})',
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w500,
                                color: success,
                              ),
                            )
                          else if (_existingDigitalFile != null)
                            Text(
                              'Enregistré : ${_existingDigitalFile!.pageCount} page(s) · ${_existingDigitalFile!.formattedSize}',
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w500,
                                color: success,
                              ),
                            )
                          else
                            Text(
                              'Format PDF uniquement · ${formatBytesLabel(widget.config.maxDigitalFileSizeBytes)} max. Stockage privé sécurisé.',
                              style: TextStyle(fontSize: 13, height: 1.35, color: secondary),
                            ),
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              Expanded(
                                child: NrisaButton(
                                  label: (_pendingDigitalFile != null || _existingDigitalFile != null)
                                      ? 'Remplacer le fichier PDF'
                                      : 'Choisir un fichier PDF',
                                  variant: NrisaButtonVariant.secondary,
                                  onPressed: _isSaving ? null : _pickDigitalPdf,
                                ),
                              ),
                              if (_existingDigitalFile != null && _pendingDigitalFile == null) ...[
                                const SizedBox(width: 8),
                                CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 10),
                                  minimumSize: const Size(
                                    NrisaTheme.minTouchTarget,
                                    NrisaTheme.minTouchTarget,
                                  ),
                                  onPressed: _isSaving ? null : _deleteExistingDigitalPdf,
                                  child: Text(
                                    'Supprimer',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                      color: danger,
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        "Je certifie détenir les droits d'auteur sur ce document.",
                        style: TextStyle(fontSize: 14, color: primary),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Semantics(
                      label: "Certification des droits d'auteur",
                      toggled: _rightsCertified,
                      child: CupertinoSwitch(
                        value: _rightsCertified,
                        onChanged: _isSaving
                            ? null
                            : (value) => setState(() => _rightsCertified = value),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 20),
            NrisaButton(
              label: _isEditing ? 'Enregistrer les modifications' : 'Publier le document',
              isLoading: _isSaving,
              onPressed: _isSaving ? null : _submit,
            ),
            const SizedBox(height: 8),
            Text(
              widget.config.requireDocumentApproval
                  ? 'Chaque nouveau document est soumis à validation par la modération avant publication.'
                  : 'La publication automatique est active selon les paramètres actuels.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, color: secondary),
            ),
          ],
        ),
      ),
    );
  }
}
