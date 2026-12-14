import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('API Panier (Documents physiques — Option A) — Étape 2', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: kv,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAs(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaCart#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-cart-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      `DELETE FROM cart_items;
       DELETE FROM order_status_events;
       DELETE FROM document_stock_movements;
       DELETE FROM orders;
       DELETE FROM delivery_addresses;
       DELETE FROM ledger_entries;
       DELETE FROM wallets;
       DELETE FROM documents;
       DELETE FROM refresh_tokens;
       DELETE FROM rate_limit_buckets;
       DELETE FROM security_logs;
       DELETE FROM users;`,
    );

    const pwHash = await hashPassword('NrisaCart#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
           ('usr_seller', '+22670000201', 'seller.cart@nrisa.bf', ?, 'Librairie Ouaga', '["client","seller"]', 'BF', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_buyer_1', '+22670000202', 'buyer1.cart@nrisa.bf', ?, 'Moussa Kabore', '["client"]', 'BF', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_buyer_2', '+22670000203', 'buyer2.cart@nrisa.bf', ?, 'Mariam Diallo', '["client"]', 'BF', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
           ('doc_phys_1', 'usr_seller', 'Code du Travail BF', 'Résumé code travail', 'Description complète', 'droit', 'physical', 5000, 'XOF', 'BF', 10, 'approved', 1),
           ('doc_phys_2', 'usr_seller', 'Comptabilité SYSCOHADA', 'Résumé compta', 'Description complète', 'gestion', 'physical', 3500, 'XOF', 'BF', 4, 'approved', 1),
           ('doc_dig_1', 'usr_seller', 'Annales PDF Numérique', 'Résumé numérique', 'Description complète', 'scolaire', 'digital', 2000, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_b1', 'usr_buyer_1', 'Maison', 'Moussa Kabore', '+22670000202', 'Avenue Kwame Nkrumah 12', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
      )
      .run();
  });

  it('applique Option A (refuse les numériques), la validation stricte et l’isolation anti-IDOR', async () => {
    const unauth = await app.request('/v1/cart', { method: 'GET' }, createEnv());
    expect(unauth.status).toBe(401);

    const sellerToken = await loginAs('seller.cart@nrisa.bf', '196.28.82.1');
    const buyer1Token = await loginAs('buyer1.cart@nrisa.bf', '196.28.82.2');
    const buyer2Token = await loginAs('buyer2.cart@nrisa.bf', '196.28.82.3');

    // Document numérique refusé dans le panier (Option A)
    const digRes = await app.request(
      '/v1/cart/items/doc_dig_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 1 }),
      },
      createEnv(),
    );
    expect(digRes.status).toBe(400);
    expect(((await digRes.json()) as { error: { code: string } }).error.code).toBe(
      'DOCUMENT_NOT_PHYSICAL',
    );

    // Le vendeur ne peut pas ajouter son propre document
    const selfRes = await app.request(
      '/v1/cart/items/doc_phys_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ quantity: 1 }),
      },
      createEnv(),
    );
    expect(selfRes.status).toBe(400);
    expect(((await selfRes.json()) as { error: { code: string } }).error.code).toBe(
      'SELF_ORDER_NOT_ALLOWED',
    );

    // Champ inattendu (tentative de manipulation du prix) refusé
    const tamperRes = await app.request(
      '/v1/cart/items/doc_phys_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 1, unitPrice: 1 }),
      },
      createEnv(),
    );
    expect(tamperRes.status).toBe(400);

    // Quantité supérieure au stock -> 409
    const overStock = await app.request(
      '/v1/cart/items/doc_phys_2',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 9 }),
      },
      createEnv(),
    );
    expect(overStock.status).toBe(409);

    // Ajout valide par Buyer 1
    const okAdd = await app.request(
      '/v1/cart/items/doc_phys_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 2 }),
      },
      createEnv(),
    );
    expect(okAdd.status).toBe(200);

    // Anti-IDOR : Buyer 2 ne voit pas le panier de Buyer 1 et ne peut pas utiliser son adresse
    const b2Cart = await app.request(
      '/v1/cart',
      { method: 'GET', headers: { Authorization: `Bearer ${buyer2Token}` } },
      createEnv(),
    );
    expect(b2Cart.status).toBe(200);
    expect(((await b2Cart.json()) as { cart: { items: unknown[] } }).cart.items).toHaveLength(0);

    const b2ForeignAddr = await app.request(
      '/v1/cart/quote',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer2Token}` },
        body: JSON.stringify({ deliveryAddressId: 'addr_b1' }),
      },
      createEnv(),
    );
    expect(b2ForeignAddr.status).toBe(404);
  });

  it('calcule sous-total, livraison estimée et total côté serveur puis paie le panier par portefeuille', async () => {
    const buyer1Token = await loginAs('buyer1.cart@nrisa.bf', '196.28.82.10');

    // Ajouter 2 documents physiques (2x 5000 + 1x 3500 = 13500 XOF)
    await app.request(
      '/v1/cart/items/doc_phys_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 2 }),
      },
      createEnv(),
    );
    const secondAdd = await app.request(
      '/v1/cart/items/doc_phys_2',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ quantity: 1 }),
      },
      createEnv(),
    );
    expect(secondAdd.status).toBe(200);
    const cartPayload = (await secondAdd.json()) as {
      cart: {
        items: Array<{ documentId: string; quantity: number; lineSubtotal: number }>;
        summary: {
          distinctDocumentsCount: number;
          totalQuantity: number;
          subtotalAmount: number;
          estimatedDeliveryFee: number;
          estimatedTotalAmount: number;
          currency: string;
        };
      };
    };

    expect(cartPayload.cart.summary.distinctDocumentsCount).toBe(2);
    expect(cartPayload.cart.summary.totalQuantity).toBe(3);
    expect(cartPayload.cart.summary.subtotalAmount).toBe(13500);
    expect(cartPayload.cart.summary.estimatedDeliveryFee).toBeGreaterThan(0);
    expect(cartPayload.cart.summary.estimatedTotalAmount).toBe(
      13500 + cartPayload.cart.summary.estimatedDeliveryFee,
    );

    // Pré-vérification solde insuffisant avant débit -> 409 et aucune commande créée
    const poorCheckout = await app.request(
      '/v1/cart/checkout',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyer1Token}`,
          'Idempotency-Key': 'cart-checkout-poor-1',
        },
        body: JSON.stringify({
          paymentMethod: 'wallet',
          deliveryAddressId: 'addr_b1',
          pin: '246810',
        }),
      },
      createEnv(),
    );
    expect(poorCheckout.status).toBe(409);

    // Configurer le PIN portefeuille et créditer 50 000 XOF
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1Token}` },
        body: JSON.stringify({ pin: '246810', currentPassword: 'NrisaCart#2026!' }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    const wallet = await ensureUserWallet(createEnv(), 'usr_buyer_1');
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 50000,
      currency: 'XOF',
      referenceType: 'test_topup',
      referenceId: 'topup_cart_1',
      idempotencyKey: 'topup_cart_1',
    });

    // Checkout réussi -> 2 commandes payées, stocks décrémentés, panier vidé
    const okCheckout = await app.request(
      '/v1/cart/checkout',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyer1Token}`,
          'Idempotency-Key': 'cart-checkout-ok-1',
        },
        body: JSON.stringify({
          paymentMethod: 'wallet',
          deliveryAddressId: 'addr_b1',
          pin: '246810',
        }),
      },
      createEnv(),
    );
    expect(okCheckout.status).toBe(201);
    const checkoutJson = (await okCheckout.json()) as {
      paidCount: number;
      pendingPaymentCount: number;
      subtotalAmount: number;
      deliveryFeeAmount: number;
      totalCharged: number;
      orders: Array<{ paid: boolean }>;
      cart: { items: unknown[]; summary: { totalQuantity: number } };
    };
    expect(checkoutJson.paidCount).toBe(2);
    expect(checkoutJson.pendingPaymentCount).toBe(0);
    expect(checkoutJson.subtotalAmount).toBe(13500);
    expect(checkoutJson.totalCharged).toBe(13500 + checkoutJson.deliveryFeeAmount);
    expect(checkoutJson.cart.items).toHaveLength(0);
    expect(checkoutJson.cart.summary.totalQuantity).toBe(0);

    const stock1 = await db
      .prepare('SELECT stock_quantity FROM documents WHERE id = ?')
      .bind('doc_phys_1')
      .first<{ stock_quantity: number }>();
    const stock2 = await db
      .prepare('SELECT stock_quantity FROM documents WHERE id = ?')
      .bind('doc_phys_2')
      .first<{ stock_quantity: number }>();
    expect(stock1?.stock_quantity).toBe(8);
    expect(stock2?.stock_quantity).toBe(3);
  });
});
