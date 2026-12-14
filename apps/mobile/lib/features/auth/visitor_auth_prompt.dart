import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';

enum VisitorAuthReason {
  viewFullDocument,
  purchasePhysical,
  subscribeDigital,
  fullCatalog,
  openWallet,
  becomeSeller,
  becomeCourier,
  reportDocument,
  general,
}

class PendingAuthAction {
  const PendingAuthAction({
    required this.reason,
    this.documentId,
    this.documentTitle,
    this.preferRegister = false,
  });

  final VisitorAuthReason reason;
  final String? documentId;
  final String? documentTitle;
  final bool preferRegister;

  String get sheetTitle {
    return switch (reason) {
      VisitorAuthReason.viewFullDocument => 'Lire la fiche complète',
      VisitorAuthReason.purchasePhysical => 'Commander ce document',
      VisitorAuthReason.subscribeDigital => 'Lire avec un abonnement',
      VisitorAuthReason.fullCatalog => 'Accéder à tout le catalogue',
      VisitorAuthReason.openWallet => 'Accéder au portefeuille',
      VisitorAuthReason.becomeSeller => 'Devenir vendeur',
      VisitorAuthReason.becomeCourier => 'Devenir livreur',
      VisitorAuthReason.reportDocument => 'Signaler ce document',
      VisitorAuthReason.general => 'Connexion requise',
    };
  }

  String get sheetMessage {
    final quotedTitle = (documentTitle != null && documentTitle!.trim().isNotEmpty)
        ? '« ${documentTitle!.trim()} »'
        : 'ce document';

    return switch (reason) {
      VisitorAuthReason.viewFullDocument =>
        'Connectez-vous ou créez un compte gratuit pour lire la description complète et les informations détaillées de $quotedTitle.',
      VisitorAuthReason.purchasePhysical =>
        'Connectez-vous ou créez un compte gratuit pour commander $quotedTitle et suivre sa livraison en direct.',
      VisitorAuthReason.subscribeDigital =>
        "Connectez-vous ou créez un compte gratuit pour souscrire un abonnement et lire $quotedTitle dans l'application.",
      VisitorAuthReason.fullCatalog =>
        "Le mode visiteur affiche un aperçu limité du catalogue. Connectez-vous pour explorer l'ensemble des documents disponibles.",
      VisitorAuthReason.openWallet =>
        'Connectez-vous pour consulter votre portefeuille, recharger votre solde et suivre vos transactions.',
      VisitorAuthReason.becomeSeller =>
        'Connectez-vous ou créez un compte pour soumettre votre demande de vendeur et publier vos documents.',
      VisitorAuthReason.becomeCourier =>
        'Connectez-vous ou créez un compte pour soumettre votre demande de livreur avec vos pièces justificatives.',
      VisitorAuthReason.reportDocument =>
        'Connectez-vous pour signaler un contenu litigieux ou une atteinte aux droits d’auteur sur $quotedTitle.',
      VisitorAuthReason.general =>
        'Connectez-vous ou créez un compte gratuit pour profiter de toutes les fonctionnalités NRISA.',
    };
  }

  String get loginBannerMessage {
    final quotedTitle = (documentTitle != null && documentTitle!.trim().isNotEmpty)
        ? '« ${documentTitle!.trim()} »'
        : 'ce document';

    return switch (reason) {
      VisitorAuthReason.viewFullDocument =>
        'Connectez-vous pour consulter la fiche complète de $quotedTitle.',
      VisitorAuthReason.purchasePhysical =>
        'Connectez-vous pour commander $quotedTitle.',
      VisitorAuthReason.subscribeDigital =>
        'Connectez-vous pour vous abonner et lire $quotedTitle.',
      VisitorAuthReason.fullCatalog =>
        "Connectez-vous pour débloquer l'intégralité du catalogue.",
      VisitorAuthReason.openWallet =>
        'Connectez-vous pour ouvrir votre portefeuille.',
      VisitorAuthReason.becomeSeller =>
        'Connectez-vous pour envoyer votre demande « Devenir vendeur ».',
      VisitorAuthReason.becomeCourier =>
        'Connectez-vous pour envoyer votre demande « Devenir livreur ».',
      VisitorAuthReason.reportDocument =>
        'Connectez-vous pour signaler $quotedTitle à la modération.',
      VisitorAuthReason.general =>
        'Connectez-vous pour continuer votre parcours.',
    };
  }

  PendingAuthAction copyWith({bool? preferRegister}) {
    return PendingAuthAction(
      reason: reason,
      documentId: documentId,
      documentTitle: documentTitle,
      preferRegister: preferRegister ?? this.preferRegister,
    );
  }
}

enum VisitorAuthChoice { signIn, createAccount, stayGuest }

Future<VisitorAuthChoice?> showVisitorAuthPromptSheet({
  required BuildContext context,
  required AuthController authController,
  required PendingAuthAction action,
}) async {
  final choice = await showNrisaSheet<VisitorAuthChoice>(
    context: context,
    title: action.sheetTitle,
    child: Builder(
      builder: (sheetContext) {
        final secondaryText = CupertinoDynamicColor.resolve(
          NrisaTheme.textSecondary,
          sheetContext,
        );
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              action.sheetMessage,
              style: TextStyle(fontSize: 14, height: 1.4, color: secondaryText),
            ),
            const SizedBox(height: 18),
            NrisaButton(
              label: 'Se connecter',
              onPressed: () => Navigator.of(sheetContext).pop(VisitorAuthChoice.signIn),
            ),
            const SizedBox(height: 10),
            NrisaButton(
              label: 'Créer un compte',
              variant: NrisaButtonVariant.secondary,
              onPressed: () => Navigator.of(sheetContext).pop(VisitorAuthChoice.createAccount),
            ),
            const SizedBox(height: 8),
            CupertinoButton(
              minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
              onPressed: () => Navigator.of(sheetContext).pop(VisitorAuthChoice.stayGuest),
              child: const Text('Continuer en visiteur'),
            ),
          ],
        );
      },
    ),
  );

  if (choice == VisitorAuthChoice.signIn) {
    authController.promptSignInFromGuest(action.copyWith(preferRegister: false));
  } else if (choice == VisitorAuthChoice.createAccount) {
    authController.promptSignInFromGuest(action.copyWith(preferRegister: true));
  }

  return choice;
}
