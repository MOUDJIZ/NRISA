import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

/**
 * NRISA — Suite de tests de charge k6 (Étape 11.2 / Section 13 du cahier des charges)
 *
 * Profils supportés via variable d'environnement `PROFILE` :
 *   - smoke (défaut) : validation rapide (10 VU pendant 30 s)
 *   - load           : charge nominale soutenue (jusqu'à 50 VU pendant 3 min)
 *   - spike          : pic brutal de commandes & catalogue (jusqu'à 120 VU)
 *
 * Variables d'environnement utiles :
 *   BASE_URL         : URL de l'API (défaut: http://127.0.0.1:8787)
 *   PROFILE          : smoke | load | spike (défaut: smoke)
 *   TEST_IDENTIFIER  : téléphone ou e-mail client pré-créé pour les scénarios authentifiés
 *   TEST_PASSWORD    : mot de passe du compte client
 *   TEST_WALLET_PIN  : code PIN 4 chiffres du portefeuille (optionnel pour pic de commandes)
 *   TEST_ADDRESS_ID  : identifiant d'adresse de livraison (optionnel pour pic de commandes)
 *   TEST_PHYSICAL_DOC_ID : ID d'un document physique avec stock suffisant (optionnel)
 */

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const PROFILE = (__ENV.PROFILE || 'smoke').toLowerCase();

const catalogDuration = new Trend('nrisa_catalog_duration', true);
const authReadDuration = new Trend('nrisa_auth_read_duration', true);
const orderQuoteDuration = new Trend('nrisa_order_quote_duration', true);
const orderCreateDuration = new Trend('nrisa_order_create_duration', true);
const businessErrors = new Rate('nrisa_business_error_rate');
const ordersCreated = new Counter('nrisa_orders_created_total');

const PROFILES = {
  smoke: {
    catalogVus: 6,
    authVus: 3,
    spikePeakVus: 4,
    steadyDuration: '25s',
  },
  load: {
    catalogVus: 30,
    authVus: 15,
    spikePeakVus: 10,
    steadyDuration: '2m',
  },
  spike: {
    catalogVus: 80,
    authVus: 25,
    spikePeakVus: 30,
    steadyDuration: '1m30s',
  },
};

const cfg = PROFILES[PROFILE] || PROFILES.smoke;

export const options = {
  scenarios: {
    catalog_browsing: {
      executor: 'ramping-vus',
      exec: 'catalogBrowsingScenario',
      startVUs: 1,
      stages: [
        { duration: '10s', target: cfg.catalogVus },
        { duration: cfg.steadyDuration, target: cfg.catalogVus },
        { duration: '10s', target: 0 },
      ],
    },
    authenticated_reads: {
      executor: 'ramping-vus',
      exec: 'authenticatedReadsScenario',
      startVUs: 1,
      stages: [
        { duration: '10s', target: cfg.authVus },
        { duration: cfg.steadyDuration, target: cfg.authVus },
        { duration: '10s', target: 0 },
      ],
    },
    order_spike: {
      executor: 'ramping-vus',
      exec: 'orderSpikeScenario',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 2 },
        { duration: '15s', target: cfg.spikePeakVus },
        { duration: '15s', target: 2 },
        { duration: '5s', target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    nrisa_business_error_rate: ['rate<0.01'],
    nrisa_catalog_duration: ['p(95)<250', 'p(99)<600'],
    nrisa_auth_read_duration: ['p(95)<350', 'p(99)<800'],
    nrisa_order_quote_duration: ['p(95)<400'],
    nrisa_order_create_duration: ['p(95)<650'],
    http_req_duration: ['p(95)<500', 'p(99)<1200'],
  },
};

export function setup() {
  const healthRes = http.get(`${BASE_URL}/health`, { tags: { endpoint: 'health' } });
  check(healthRes, { 'health 200': (r) => r.status === 200 });

  const metaRes = http.get(`${BASE_URL}/v1/meta`, { tags: { endpoint: 'meta' } });
  check(metaRes, { 'meta 200': (r) => r.status === 200 });

  const listRes = http.get(`${BASE_URL}/v1/catalog/documents?limit=20`, {
    tags: { endpoint: 'catalog_setup' },
  });
  let docIds = [];
  let physicalDocId = __ENV.TEST_PHYSICAL_DOC_ID || null;
  if (listRes.status === 200) {
    const parsed = listRes.json();
    const docs = (parsed && parsed.documents) || [];
    docIds = docs.map((d) => d.id);
    if (!physicalDocId) {
      const foundPhysical = docs.find((d) => d.docType === 'physical' && d.inStock);
      if (foundPhysical) physicalDocId = foundPhysical.id;
    }
  }

  let accessToken = null;
  if (__ENV.TEST_IDENTIFIER && __ENV.TEST_PASSWORD) {
    const loginRes = http.post(
      `${BASE_URL}/v1/auth/login`,
      JSON.stringify({
        identifier: __ENV.TEST_IDENTIFIER,
        password: __ENV.TEST_PASSWORD,
        deviceLabel: 'k6-load-runner',
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        tags: { endpoint: 'auth_login' },
      },
    );
    if (loginRes.status === 200) {
      accessToken = loginRes.json('accessToken');
    }
  }

  return {
    docIds,
    physicalDocId,
    accessToken,
    walletPin: __ENV.TEST_WALLET_PIN || null,
    addressId: __ENV.TEST_ADDRESS_ID || null,
  };
}

export function catalogBrowsingScenario(data) {
  group('catalogue_visiteur_et_connexion_faible', () => {
    const catRes = http.get(`${BASE_URL}/v1/catalog/categories`, {
      tags: { endpoint: 'catalog_categories' },
    });
    catalogDuration.add(catRes.timings.duration);
    const catOk = check(catRes, { 'categories 200': (r) => r.status === 200 });
    businessErrors.add(!catOk);

    const queries = [
      '/v1/catalog/documents?limit=20&offset=0&sort=recent',
      '/v1/catalog/documents?compact=true&limit=10&offset=0',
      '/v1/catalog/documents?type=digital&limit=20',
      '/v1/catalog/documents?type=physical&inStock=true&sort=price_asc&limit=20',
      '/v1/catalog/documents?q=droit&limit=20',
    ];
    const pickedQuery = queries[Math.floor(Math.random() * queries.length)];
    const listRes = http.get(`${BASE_URL}${pickedQuery}`, {
      tags: { endpoint: 'catalog_documents' },
    });
    catalogDuration.add(listRes.timings.duration);
    const listOk = check(listRes, {
      'catalog list 200': (r) => r.status === 200,
      'catalog has documents array': (r) => Array.isArray(r.json('documents')),
    });
    businessErrors.add(!listOk);

    if (data.docIds && data.docIds.length > 0) {
      const docId = data.docIds[Math.floor(Math.random() * data.docIds.length)];
      const detailRes = http.get(`${BASE_URL}/v1/catalog/documents/${docId}`, {
        tags: { endpoint: 'catalog_detail' },
      });
      catalogDuration.add(detailRes.timings.duration);
      const detailOk = check(detailRes, { 'catalog detail 200': (r) => r.status === 200 });
      businessErrors.add(!detailOk);
    }
  });

  sleep(0.3 + Math.random() * 0.5);
}

export function authenticatedReadsScenario(data) {
  if (!data.accessToken) {
    // Mode dégradé sans identifiants : vérifie les lectures publiques /v1/meta et /health
    const metaRes = http.get(`${BASE_URL}/v1/meta`, { tags: { endpoint: 'meta' } });
    authReadDuration.add(metaRes.timings.duration);
    businessErrors.add(metaRes.status !== 200);
    sleep(0.5);
    return;
  }

  const headers = { Authorization: `Bearer ${data.accessToken}` };

  group('lectures_client_authentifie', () => {
    const walletRes = http.get(`${BASE_URL}/v1/wallet`, {
      headers,
      tags: { endpoint: 'wallet_get' },
    });
    authReadDuration.add(walletRes.timings.duration);
    const walletOk = check(walletRes, { 'wallet 200': (r) => r.status === 200 });
    businessErrors.add(!walletOk);

    const notifRes = http.get(`${BASE_URL}/v1/notifications?limit=20`, {
      headers,
      tags: { endpoint: 'notifications_list' },
    });
    authReadDuration.add(notifRes.timings.duration);
    const notifOk = check(notifRes, { 'notifications 200': (r) => r.status === 200 });
    businessErrors.add(!notifOk);

    const ordersRes = http.get(`${BASE_URL}/v1/orders?limit=20`, {
      headers,
      tags: { endpoint: 'orders_list' },
    });
    authReadDuration.add(ordersRes.timings.duration);
    const ordersOk = check(ordersRes, { 'orders list 200': (r) => r.status === 200 });
    businessErrors.add(!ordersOk);
  });

  sleep(0.4 + Math.random() * 0.6);
}

export function orderSpikeScenario(data) {
  if (!data.accessToken || !data.physicalDocId || !data.addressId) {
    // En l'absence de compte de test configuré, simule le pic sur le catalogue filtré physique
    const res = http.get(`${BASE_URL}/v1/catalog/documents?type=physical&inStock=true&limit=20`, {
      tags: { endpoint: 'catalog_spike_fallback' },
    });
    catalogDuration.add(res.timings.duration);
    businessErrors.add(res.status !== 200);
    sleep(0.2);
    return;
  }

  const headers = {
    Authorization: `Bearer ${data.accessToken}`,
    'Content-Type': 'application/json',
  };

  group('pic_commandes_physiques', () => {
    const quoteRes = http.post(
      `${BASE_URL}/v1/orders/quote`,
      JSON.stringify({
        documentId: data.physicalDocId,
        quantity: 1,
        deliveryAddressId: data.addressId,
      }),
      { headers, tags: { endpoint: 'orders_quote' } },
    );
    orderQuoteDuration.add(quoteRes.timings.duration);
    const quoteOk = check(quoteRes, { 'quote 200': (r) => r.status === 200 });
    businessErrors.add(!quoteOk);

    if (data.walletPin && quoteOk) {
      const idemKey = `k6-ord-${__VU}-${__ITER}-${Date.now()}`;
      const createRes = http.post(
        `${BASE_URL}/v1/orders`,
        JSON.stringify({
          documentId: data.physicalDocId,
          quantity: 1,
          deliveryAddressId: data.addressId,
          paymentMethod: 'wallet',
          pin: data.walletPin,
        }),
        {
          headers: { ...headers, 'Idempotency-Key': idemKey },
          tags: { endpoint: 'orders_create' },
        },
      );
      orderCreateDuration.add(createRes.timings.duration);
      // 201 (créée) ou 409 (rupture de stock / solde insuffisant légitime en fin de pic)
      const createValid = check(createRes, {
        'order 201 or 409 business guard': (r) => r.status === 201 || r.status === 409,
      });
      businessErrors.add(!createValid);
      if (createRes.status === 201) {
        ordersCreated.add(1);
      }
    }
  });

  sleep(0.2 + Math.random() * 0.4);
}
