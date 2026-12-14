import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';

void main() {
  group('Modèles Catalogue & Filtres — Étape 3.1', () {
    test('désérialise les catégories et pages catalogue visiteur vs connecté', () {
      final category = CatalogCategory.fromJson({
        'id': 'cat_droit',
        'slug': 'droit-fiscalite',
        'name': 'Droit & Fiscalité',
        'description': 'Codes et textes OHADA',
        'iconName': 'scale',
        'displayOrder': 3,
        'documentCount': 12,
      });

      expect(category.id, 'cat_droit');
      expect(category.slug, 'droit-fiscalite');
      expect(category.documentCount, 12);

      final page = CatalogPageResult.fromJson({
        'documents': [
          {
            'id': 'doc_1',
            'title': 'Droit OHADA Pratique',
            'shortSummary': 'Manuel complet…',
            'summaryTruncated': true,
            'category': {
              'id': 'cat_droit',
              'slug': 'droit-fiscalite',
              'name': 'Droit & Fiscalité',
            },
            'docType': 'digital',
            'priceAmount': 3500,
            'currency': 'XOF',
            'countryCode': 'BF',
            'hasCover': true,
            'coverUrl': '/v1/catalog/documents/doc_1/cover',
            'inStock': true,
            'pageCount': 148,
            'sellerName': 'Librairie Ouaga',
            'createdAt': '2026-12-01 10:00:00',
          },
        ],
        'total': 30,
        'visibleTotal': 24,
        'limit': 20,
        'offset': 0,
        'actor': 'visitor',
        'visitorLimited': true,
        'visitorRules': {'summaryMaxChars': 180, 'maxPublicDocuments': 24},
      });

      expect(page.total, 30);
      expect(page.visibleTotal, 24);
      expect(page.visitorLimited, isTrue);
      expect(page.documents.single.docType, CatalogDocumentType.digital);
      expect(page.documents.single.summaryTruncated, isTrue);
      expect(page.documents.single.pageCount, 148);
    });

    test('désérialise le détail document en mode aperçu visiteur et complet connecté', () {
      final visitorDetail = CatalogDocumentDetail.fromJson({
        'id': 'doc_1',
        'accessLevel': 'visitor_preview',
        'title': 'Droit OHADA',
        'shortSummary': 'Aperçu…',
        'fullDescription': null,
        'category': {'id': 'cat_droit', 'slug': 'droit-fiscalite', 'name': 'Droit & Fiscalité'},
        'docType': 'physical',
        'priceAmount': 5000,
        'currency': 'XOF',
        'countryCode': 'BF',
        'hasCover': false,
        'coverUrl': null,
        'inStock': true,
        'stockQuantity': null,
        'pageCount': null,
        'rightsCertified': true,
        'seller': {'id': 'u_seller', 'fullName': 'Librairie Ouaga'},
        'requiresAuthForFullText': true,
        'requiresAuthForPurchase': true,
        'createdAt': '2026-12-01 10:00:00',
        'updatedAt': '2026-12-01 10:00:00',
      });

      expect(visitorDetail.accessLevel, 'visitor_preview');
      expect(visitorDetail.fullDescription, isNull);
      expect(visitorDetail.requiresAuthForFullText, isTrue);
      expect(visitorDetail.requiresAuthForPurchase, isTrue);

      final userDetail = CatalogDocumentDetail.fromJson({
        'id': 'doc_1',
        'accessLevel': 'authenticated_full',
        'title': 'Droit OHADA',
        'shortSummary': 'Résumé complet',
        'fullDescription': 'Chapitres complets disponibles.',
        'category': {'id': 'cat_droit', 'slug': 'droit-fiscalite', 'name': 'Droit & Fiscalité'},
        'docType': 'physical',
        'priceAmount': 5000,
        'currency': 'XOF',
        'countryCode': 'BF',
        'hasCover': false,
        'coverUrl': null,
        'inStock': true,
        'stockQuantity': 12,
        'pageCount': null,
        'rightsCertified': true,
        'seller': {'id': 'u_seller', 'fullName': 'Librairie Ouaga'},
        'requiresAuthForFullText': false,
        'requiresAuthForPurchase': false,
        'createdAt': '2026-12-01 10:00:00',
        'updatedAt': '2026-12-01 10:00:00',
      });

      expect(userDetail.accessLevel, 'authenticated_full');
      expect(userDetail.fullDescription, 'Chapitres complets disponibles.');
      expect(userDetail.stockQuantity, 12);
      expect(userDetail.requiresAuthForFullText, isFalse);
    });

    test('construit proprement les paramètres de recherche et de filtres', () {
      const base = CatalogSearchFilter();
      final updated = base.copyWith(
        query: '  OHADA ',
        category: 'droit-fiscalite',
        type: CatalogDocumentType.digital,
        country: 'bf',
        minPrice: 1000,
        maxPrice: 10000,
        inStock: true,
        sort: CatalogSortOption.priceAsc,
        limit: 15,
        offset: 30,
      );

      expect(updated.toQueryParameters(), {
        'sort': 'price_asc',
        'limit': '15',
        'offset': '30',
        'q': 'OHADA',
        'category': 'droit-fiscalite',
        'type': 'digital',
        'country': 'BF',
        'minPrice': '1000',
        'maxPrice': '10000',
        'inStock': 'true',
      });
    });
  });
}
