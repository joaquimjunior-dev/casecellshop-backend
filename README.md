# CaseCellShop — Backend Challenge (Nível Sênior)

Serviço backend para o desafio técnico da CaseCellShop. Implementa catálogo de produtos com cache, checkout assíncrono e rastreamento de pedidos com observabilidade, prevenção de overselling e idempotência.

---

## Stack

- **Runtime:** Node.js 20+
- **Linguagem:** TypeScript 5
- **Framework:** Express 4
- **Logs:** Pino (JSON estruturado)
- **Testes:** Jest + Supertest
- **Fila:** In-memory (simula BullMQ/RabbitMQ)
- **Cache:** In-memory (simula Redis)
- **ERP:** Fake client com latência e falhas simuladas

> **Nota:** Dados em memória são usados intencionalmente para manter o projeto simples e executável sem dependências externas. Os comentários no código indicam exatamente onde cada componente seria substituído em produção (Redis, MySQL/Postgres, BullMQ, OpenTelemetry).

---

## Como rodar

### Pré-requisitos
- Node.js >= 18
- npm >= 9

### Instalação e execução

```bash
# Clonar o repositório
git clone https://github.com/SEU_USUARIO/casecellshop-backend.git
cd casecellshop-backend

# Instalar dependências
npm install

# Rodar em modo desenvolvimento
npm run dev

# Compilar e rodar em modo produção
npm run build && npm start
```

A API estará disponível em `http://localhost:3000`.

### Rodar testes

```bash
npm test
# Com cobertura
npm run test:coverage
```

---

## Endpoints

| Método | Endpoint | Descrição |
|--------|----------|-----------|
| GET | `/products` | Lista produtos (com cache) |
| GET | `/products/:id` | Produto por ID |
| POST | `/checkout` | Inicia checkout assíncrono |
| GET | `/orders/:orderId/status` | Status do pedido |
| GET | `/health` | Liveness probe |
| GET | `/metrics` | Métricas (formato texto) |

---

## Exemplos de uso

### GET /products
```bash
curl http://localhost:3000/products
```

### POST /checkout
```bash
curl -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "customerId": "CUST-001",
    "items": [
      { "productId": "prod-001", "quantity": 2 },
      { "productId": "prod-002", "quantity": 1 }
    ]
  }'
```

Resposta (202 Accepted):
```json
{
  "orderId": "ORD-A1B2C3D4",
  "status": "QUEUED",
  "message": "Your order is being processed. Use the orderId to track status.",
  "links": { "status": "/orders/ORD-A1B2C3D4/status" }
}
```

### GET /orders/:orderId/status
```bash
curl http://localhost:3000/orders/ORD-A1B2C3D4/status
```

---

## Decisões de arquitetura e trade-offs

### Cache (GET /products)
- **Estratégia:** Cache-aside com TTL de 2 minutos.
- **Stampede prevention:** Mutex lock por chave — apenas uma requisição busca no ERP quando o cache expira; as demais recebem 503 com `retryAfterMs`.
- **Produção:** Substituir `InMemoryCache` por `ioredis`. Usar `SETEX` para TTL e `SET NX` para o lock. Considerar Refresh-Ahead para top SKUs.
- **Trade-off aceito:** TTL de 2 minutos significa que preços/estoque podem estar levemente desatualizados na vitrine — aceitável para leitura; o checkout sempre opera sobre estoque real.

### Prevenção de overselling (POST /checkout)
- **Estratégia:** Mutex por SKU + decremento atômico em memória.
- **Produção:** Redis `DECRBY` + Lua script para garantir atomicidade distribuída entre múltiplas instâncias da API.
- **Trade-off aceito:** O mutex in-memory não funciona em múltiplas instâncias. Isso é explícito no código.

### Checkout assíncrono e idempotência
- **Fluxo:** Gravar pedido como `PENDING` → publicar na fila → retornar 202.
- **Por que gravar antes de publicar:** Evita mensagem fantasma (worker processando pedido inexistente).
- **Idempotency-Key:** Armazenado em Map; pedidos duplicados retornam o orderId original sem criar novo pedido ou deduzir estoque novamente.
- **Produção:** Usar padrão Outbox (gravar pedido e evento na mesma transação DB) para garantia total.

### Resiliência do worker
- **Retry:** 4 tentativas com backoff (0s, 2s, 5s, 10s no demo; produção: 0, 30s, 2min, 10min).
- **DLQ:** Após 4 falhas, mensagem vai para DLQ e estoque é liberado de volta.
- **Reconciliação:** Em produção, um job periódico verificaria pedidos em `QUEUED` há mais de X minutos sem transição.

### Observabilidade
- **Logs:** JSON estruturado com `correlationId`, `requestId`, `orderId`, `event`, `durationMs` em todo fluxo.
- **Métricas:** Counters, gauges e histograms expostos em `/metrics`. Em produção: exportar via `prom-client` para Prometheus/Datadog.
- **Traces:** Stub de spans com propagação W3C TraceContext. Em produção: substituir por `@opentelemetry/sdk-node` + exporter OTLP.

---

## Dashboard / Alerta / Runbook (Datadog)

### Dashboard sugerido
```
┌─────────────────────────────────────────────────────────────┐
│ CaseCellShop API — Overview                                 │
├──────────────────┬──────────────────┬───────────────────────┤
│ Requests/min     │ Error rate (5xx) │ p95 Latency           │
│ [timeseries]     │ [timeseries]     │ [timeseries]          │
├──────────────────┼──────────────────┼───────────────────────┤
│ Cache hit ratio  │ Queue depth      │ DLQ depth             │
│ [gauge]          │ [gauge]          │ [gauge - ALERTA se>0] │
├──────────────────┼──────────────────┼───────────────────────┤
│ ERP response p95 │ Checkout success │ Stock oversell        │
│ [histogram]      │ [counter]        │ [counter - ALERTA]    │
└──────────────────┴──────────────────┴───────────────────────┘
```

### Alertas críticos
| Alerta | Condição | Ação |
|--------|----------|------|
| DLQ com mensagens | `dlq_depth > 0` | Investigar logs do worker, verificar ERP |
| Overselling detectado | `stock_oversell_attempts_total > 0` | Verificar concorrência, acionar engenharia |
| API indisponível | Error rate > 5% por 2min | PagerDuty — verificar logs de erro |
| ERP lento | `erp_response_time_ms p95 > 3000ms` | Verificar ERP, ativar circuit breaker |

### Runbook — DLQ com mensagens
1. Acessar Datadog → Logs → filtrar `event:dlq.message_moved`
2. Identificar `lastError` da mensagem — timeout, erro 5xx ou bug?
3. Se ERP instável: aguardar recuperação, reprocessar DLQ via endpoint admin
4. Se bug no worker: corrigir, fazer deploy, reprocessar DLQ
5. Notificar time de negócio sobre pedidos em atraso
6. Confirmar `dlq_depth = 0` após resolução

---

## Estrutura do projeto

```
casecellshop-backend/
├── src/
│   ├── index.ts                    # Entry point, app factory
│   ├── middleware/
│   │   └── correlation.ts          # correlationId injection
│   ├── observability/
│   │   ├── logger.ts               # Pino structured logger
│   │   ├── metrics.ts              # In-memory metrics store
│   │   └── tracing.ts              # Distributed tracing stub
│   ├── routes/
│   │   ├── products.ts             # GET /products
│   │   ├── checkout.ts             # POST /checkout
│   │   ├── orders.ts               # GET /orders/:id/status
│   │   └── internal.ts             # /health, /metrics
│   ├── services/
│   │   ├── cache.ts                # In-memory cache with TTL
│   │   ├── erpClient.ts            # Fake ERP with simulated latency
│   │   ├── queue.ts                # In-memory queue with retry/DLQ
│   │   ├── stockService.ts         # Atomic stock reservation
│   │   └── store.ts                # In-memory data (products, orders)
│   └── workers/
│       └── checkoutWorker.ts       # Async checkout processor
├── tests/
│   └── api.test.ts                 # Integration + concurrency tests
├── openapi.yaml                    # API contract
├── RESPOSTAS_CONCEITUAIS.md        # Parte 1.A — respostas teóricas
├── PROMPTS.md                      # Registro de prompts de IA
├── package.json
├── tsconfig.json
└── README.md
```

---

## Limitações conhecidas (por se tratar de desafio técnico)

| Limitação | O que seria em produção |
|-----------|------------------------|
| Cache em Map JS | Redis com `ioredis` |
| Fila em memória | BullMQ + Redis ou RabbitMQ |
| Mutex in-process | Redlock (Redis distributed lock) |
| Dados em memória | MySQL/Postgres para pedidos e estoque local |
| ERP fake | HTTP client real com circuit breaker (opossum) |
| Traces em stub | `@opentelemetry/sdk-node` + Datadog Agent |
| Métricas em texto | `prom-client` + Prometheus scrape |
| Sem autenticação | JWT + middleware de autorização |
| Sem HTTPS/TLS | Termination no load balancer |
