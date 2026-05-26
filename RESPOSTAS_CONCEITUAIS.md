# Respostas Conceituais — CaseCellShop Senior Backend Challenge

---

## Pergunta 1 — Diagnóstico, Trade-offs e Arquitetura Alvo

### Problema 01 — Performance da Vitrine

**Causa raiz:**
O acoplamento direto entre a loja virtual e o ERP via chamada REST síncrona a cada requisição. Sem nenhuma camada de cache intermediária, cada pageview vira uma query no banco MySQL do ERP — que não foi projetado para suportar milhões de leituras concorrentes. O ERP é um monolito de missão crítica; colocar carga de leitura massiva sobre ele degrada toda a empresa, não só a vitrine.

**Impacto:**
- Cliente: latência alta, páginas lentas, abandono de carrinho.
- Negócio: queda de conversão, SLA quebrado, perda de receita direta.
- Operação: ERP instável para módulos de faturamento e contábil por sobrecarga de leituras.

**Caminhos de solução:**

| Caminho | Custo | Complexidade | Latência | Consistência | Esforço Operacional |
|---|---|---|---|---|---|
| Cache Redis na loja (cache-aside) | Baixo | Baixa | Muito baixa | Eventual (TTL) | Baixo |
| Banco de leitura próprio da loja + sincronização via CDC/fila | Médio | Alta | Baixa | Quase-real-time | Alto |
| BFF (Backend for Frontend) + cache em múltiplas camadas | Médio | Média | Muito baixa | Eventual | Médio |

**Recomendação:** Cache Redis como primeira alavanca (quick win), evoluindo para banco próprio da loja sincronizado via fila/CDC em 60-90 dias.

---

### Problema 02 — Consistência de Estoque (Overselling)

**Causa raiz:**
Race condition clássica: múltiplos clientes leem o mesmo estoque disponível de forma simultânea e todos avançam para o checkout antes que qualquer um deles atualize o valor no ERP. Como não temos escrita direta no ERP, a checagem de estoque é feita via leitura e a reserva só acontece depois — janela vulnerável a concorrência.

**Impacto:**
- Cliente: compra confirmada de item sem estoque → frustração, chargeback, cancelamento.
- Negócio: prejuízo em estorno, dano de reputação, multas de SLA com marketplace.
- Operação: processo manual de cancelamento, equipe de suporte sobrecarregada.

**Caminhos de solução:**

| Caminho | Custo | Complexidade | Consistência | Trade-off |
|---|---|---|---|---|
| Atomic update condicional no banco próprio (UPDATE ... WHERE qty > 0) | Baixo | Baixa | Forte | Exige banco próprio da loja |
| Pessimistic lock (SELECT FOR UPDATE) | Baixo | Média | Forte | Baixo throughput sob alta concorrência |
| Reserva de estoque com TTL (soft lock via Redis) | Médio | Média | Forte | Precisa de reconciliação com ERP |
| Distributed lock (Redlock) | Médio | Alta | Forte | Complexidade operacional alta |

**Recomendação:** Reserva de estoque via Redis com TTL (ex: 10 minutos) como primeira etapa; banco próprio com atomic update condicional quando a sincronização estiver madura.

---

### Problema 03 — Resiliência do Checkout

**Causa raiz:**
Dependência síncrona de uma API de faturamento do ERP que é lenta e sem garantia de SLA. Um timeout na API bloqueia toda a jornada do cliente e, sem mecanismo de retry idempotente, tentativas repetidas podem gerar pedidos duplicados ou estados inconsistentes.

**Impacto:**
- Cliente: tela de erro ou spinner infinito após clicar em "Comprar".
- Negócio: pedidos perdidos, dupla cobrança, inconsistência financeira.
- Operação: sem rastreabilidade por pedido, investigação manual demorada.

**Caminhos de solução:**

| Caminho | Custo | Complexidade | Resiliência | Trade-off |
|---|---|---|---|---|
| Timeout + retry síncrono com backoff | Muito Baixo | Muito Baixa | Baixa | Bloqueia UX, não tolera falhas longas |
| Checkout assíncrono via fila (ex: BullMQ/RabbitMQ) | Médio | Média | Alta | Exige UX de "pedido em processamento" |
| Saga pattern com compensação | Alto | Alta | Muito Alta | Over-engineering para estágio atual |

**Recomendação:** Checkout assíncrono com fila + worker + polling de status. É o equilíbrio ideal entre resiliência e custo de implementação.

---

### Visão de Arquitetura 30–90 dias

```
                        ┌─────────────────────────────────────┐
                        │           Loja Virtual               │
                        │  (Next.js / React / Mobile)          │
                        └──────────────┬──────────────────────┘
                                       │ HTTP
                        ┌──────────────▼──────────────────────┐
                        │         BFF / API Gateway            │
                        │  (Node.js + TypeScript)              │
                        │  - correlationId injection           │
                        │  - rate limiting                     │
                        └──┬────────────────────┬─────────────┘
                           │                    │
              ┌────────────▼──────┐   ┌─────────▼──────────┐
              │  Cache Layer      │   │  Orders Service     │
              │  Redis            │   │  - POST /checkout   │
              │  - produtos TTL   │   │  - GET /orders/:id  │
              │  - estoque soft   │   │  - idempotency key  │
              │    lock           │   └─────────┬──────────┘
              └────────────┬──────┘             │ enqueue
                           │                    │
              ┌────────────▼──────┐   ┌─────────▼──────────┐
              │  Banco Próprio    │   │  Fila (BullMQ)      │
              │  da Loja (MySQL   │   │  - retry c/ backoff │
              │  ou Postgres)     │   │  - DLQ              │
              │  - produtos sync  │   └─────────┬──────────┘
              │  - estoque local  │             │
              │  - pedidos        │   ┌─────────▼──────────┐
              └───────────────────┘   │  ERP Worker        │
                                      │  - envia ao ERP    │
              ┌───────────────────┐   │  - reconcilia      │
              │  CDC / Sync Job   │   │  - atualiza status │
              │  (polling ERP a   │   └─────────┬──────────┘
              │   cada N min)     │             │
              └────────┬──────────┘   ┌─────────▼──────────┐
                       │              │  ERP (Monolito)     │
                       └──────────────►  - faturamento      │
                                      │  - estoque real     │
                                      └────────────────────┘

              ┌──────────────────────────────────────────────┐
              │  Observabilidade (Datadog / OpenTelemetry)    │
              │  - Logs estruturados (JSON) com correlationId │
              │  - Métricas: cache hit/miss, checkout latency │
              │  - Traces distribuídos: request → cache → ERP │
              │  - Alertas: SLO, DLQ backlog, overselling     │
              └──────────────────────────────────────────────┘
```

---

## Pergunta 2 — Cache, Invalidação e Performance da Vitrine

### Onde colocar cache e papel de cada camada

**Camada 1 — CDN (ex: Cloudflare)**
- O quê: páginas de listagem de produtos, imagens, assets estáticos.
- TTL: 5–60 minutos dependendo da volatilidade do preço.
- Papel: eliminar requisições antes mesmo de chegar no servidor.

**Camada 2 — Redis (in-process cache distribuído)**
- O quê: payload JSON de `/products`, estoque disponível por SKU, preços.
- TTL: 2–5 minutos para preços e estoque; 10–30 minutos para dados de catálogo (nome, foto, descrição).
- Papel: evitar consultas ao ERP para dados que mudam com baixa frequência.

**Camada 3 — Cache local em memória do processo (opcional)**
- O quê: dados raramente alterados (categorias, configurações de vitrine).
- TTL: 60 segundos (evita thundering herd interno entre threads/instâncias).
- Papel: reduzir latência de rede para o Redis em leituras de altíssima frequência.

---

### Estratégias de Cache

**Cache-Aside (Lazy Loading):**
```
1. Request chega
2. Verifica Redis → HIT: retorna dado
3. MISS: busca no ERP → grava no Redis com TTL → retorna dado
```
Vantagem: simples, carrega só o que é usado.
Desvantagem: primeira requisição após expiração sempre é lenta (cold miss).

**Refresh-Ahead (Proactive Refresh):**
Um job em background atualiza o cache antes do TTL expirar, para chaves de alta demanda (top 100 produtos).
Vantagem: sem cold miss para produtos populares.
Desvantagem: complexidade adicional, pode manter dados "quentes" desnecessariamente.

**Cache Stampede (Thundering Herd):**
Quando o TTL expira sob alta carga, centenas de requisições simultâneas vão ao ERP ao mesmo tempo.
Mitigações:
- **Probabilistic Early Expiration (PER):** recomputar o cache levemente antes do TTL expirar, com probabilidade crescente conforme se aproxima do vencimento.
- **Mutex/Lock no Redis:** apenas uma requisição busca no ERP; as demais aguardam ou recebem dado stale enquanto isso.
- **Stale-While-Revalidate:** retorna dado expirado imediatamente enquanto atualiza em background.

**Fallback:**
Se o Redis estiver indisponível, a aplicação deve:
1. Tentar buscar no banco próprio da loja (dados sincronizados).
2. Como último recurso, ir direto ao ERP com circuit breaker para não derrubar o monolito.
Nunca retornar erro 500 para o cliente por falha de cache.

---

### Métricas para Validar Ganho Sem Dados Obsoletos

**Para confirmar que o cache melhorou performance/custo:**
- `cache_hit_ratio` (gauge): proporção de hits vs total. Meta: >90% em regime.
- `cache_response_time_ms` (histogram): latência de resposta com cache vs sem.
- `erp_requests_per_minute` (counter): deve cair após ativar cache.
- `cache_miss_rate` (counter): pico indica expiração em massa ou invalidação desnecessária.

**Para garantir que não há dados obsoletos:**
- `cache_ttl_remaining_seconds` (gauge): monitorar distribuição do TTL remanescente.
- `price_discrepancy_count` (counter): comparar preço servido vs preço atual no ERP em sample aleatório.
- `stale_data_served_ratio` (gauge): rastrear quando stale-while-revalidate é ativado.
- `cache_invalidation_events` (counter): quantas invalidações forçadas ocorreram e por qual motivo.
- Alerta: se `price_discrepancy_count > 0` por mais de N minutos, acionar runbook de verificação.

---

## Pergunta 3 — Observabilidade

### Logs Estruturados

Todo log deve ser JSON com os campos obrigatórios:

```json
{
  "timestamp": "2025-01-15T10:30:00.000Z",
  "level": "info|warn|error",
  "service": "casecellshop-api",
  "version": "1.2.3",
  "correlationId": "uuid-v4",
  "requestId": "uuid-v4",
  "orderId": "ORD-123",
  "userId": "USR-456",
  "event": "checkout.initiated",
  "durationMs": 145,
  "statusCode": 202,
  "error": { "code": "ERP_TIMEOUT", "message": "..." },
  "meta": {}
}
```

Campos obrigatórios: `timestamp`, `level`, `service`, `correlationId`, `event`.
Campos condicionais: `orderId` (sempre que existir), `error` (somente em warn/error), `durationMs` (em operações I/O).

Eventos-chave a instrumentar:
- `cache.hit` / `cache.miss` com `cacheKey` e `ttlRemaining`
- `checkout.initiated`, `checkout.queued`, `checkout.processing`, `checkout.completed`, `checkout.failed`
- `stock.reserved`, `stock.reservation_failed`, `stock.released`
- `erp.request`, `erp.response`, `erp.timeout`, `erp.error`
- `dlq.message_received`, `dlq.message_reprocessed`

---

### Métricas (counters, gauges, histograms)

**Cache:**
- `cache_hits_total` (counter, labels: `cache_layer`, `endpoint`)
- `cache_misses_total` (counter, labels: `cache_layer`, `endpoint`)
- `cache_hit_ratio` (gauge, calculado)
- `cache_size_bytes` (gauge)
- `cache_evictions_total` (counter)

**Checkout:**
- `checkout_initiated_total` (counter, labels: `status`)
- `checkout_duration_ms` (histogram, buckets: 50, 100, 250, 500, 1000, 2500)
- `checkout_queue_depth` (gauge)
- `checkout_worker_processing_time_ms` (histogram)

**Fila / DLQ:**
- `queue_messages_published_total` (counter)
- `queue_messages_processed_total` (counter, labels: `result: success|failed`)
- `queue_messages_retried_total` (counter)
- `dlq_depth` (gauge) — alerta se > 0

**ERP:**
- `erp_requests_total` (counter, labels: `endpoint`, `status`)
- `erp_response_time_ms` (histogram)
- `erp_errors_total` (counter, labels: `error_type: timeout|5xx|circuit_open`)

**Estoque:**
- `stock_reservations_total` (counter, labels: `result: success|failed`)
- `stock_oversell_attempts_total` (counter) — alerta crítico se > 0

---

### Traces Distribuídos

**GET /products:**
```
Span: http.request GET /products
  └── Span: cache.get products:all
      ├── [HIT] → fim
      └── [MISS]
          └── Span: erp.get_products
              └── Span: cache.set products:all
```

**POST /checkout (assíncrono):**
```
Span: http.request POST /checkout
  └── Span: stock.reserve SKU-123
      └── Span: db.insert orders
          └── Span: queue.publish checkout_queue
              └── [retorna 202]

--- (assíncrono, propagando traceId) ---

Span: worker.process_checkout
  └── Span: erp.submit_order
      └── Span: db.update order_status
```

Todos os spans devem propagar o `correlationId`/`traceId` via headers (W3C TraceContext) para ligar a cadeia completa request → worker → ERP.

---

### SLI/SLO, Alertas, Dashboard e Runbook

**SLIs e SLOs:**

| SLI | SLO | Janela |
|---|---|---|
| Latência GET /products (p95) | < 200ms | 30 dias |
| Disponibilidade da API | > 99.5% | 30 dias |
| Taxa de erro checkout (5xx) | < 0.5% | 7 dias |
| DLQ depth | = 0 | Contínuo |
| Cache hit ratio | > 85% | 1 dia |
| Tempo de processamento do pedido (p95) | < 30s | 7 dias |

**Alertas:**

| Alerta | Condição | Severidade | Canal |
|---|---|---|---|
| Latência alta na vitrine | p95 > 500ms por 5min | Warning | Slack #ops |
| API indisponível | Error rate > 5% por 2min | Critical | PagerDuty |
| DLQ com mensagens | dlq_depth > 0 | Critical | PagerDuty |
| Tentativa de overselling | stock_oversell_attempts > 0 | Critical | PagerDuty |
| Cache hit ratio baixo | < 70% por 10min | Warning | Slack #ops |
| ERP timeout rate alta | > 10% por 5min | Warning | Slack #ops |

**Dashboard (Datadog / Grafana):**
- Linha do tempo: requisições/segundo, latência p50/p95/p99, error rate.
- Painel de cache: hit/miss ratio, TTL médio, invalidações.
- Painel de checkout: fila depth, tempo médio de processamento, taxa de sucesso.
- Painel de estoque: reservas bem-sucedidas, falhas, tentativas de overselling.
- Mapa de traces: visualização dos fluxos mais lentos.

**Runbook — DLQ com mensagens:**
1. Verificar logs do worker: `event: "worker.failed"` com o erro específico.
2. Verificar se o ERP está respondendo: `erp_errors_total` por tipo.
3. Se ERP instável: aguardar estabilização e reprocessar DLQ.
4. Se bug no worker: corrigir código, fazer deploy, reprocessar DLQ.
5. Alertar time de negócio sobre possível atraso nos pedidos afetados.
6. Após reprocessamento: confirmar `dlq_depth = 0` e fechar incidente.

---

## Pergunta 4 — Concorrência, Estoque e Idempotência

### Por que checagem simples é insuficiente

Uma checagem simples segue o padrão check-then-act:
```
1. SELECT estoque WHERE sku = 'X'  → retorna 5
2. IF estoque > 0 → prossegue
3. ... (tempo passa, outro processo faz o mesmo)
4. UPDATE estoque SET qty = qty - 1
```

Entre os passos 1 e 4, outra transação pode executar o mesmo fluxo. Com 10 requisições simultâneas para o último item, todas leem `qty=1`, todas aprovam, todas decrementam → estoque vai para -9 (overselling).

---

### Comparativo de Estratégias

**Atomic Update Condicional:**
```sql
UPDATE stock SET qty = qty - 1
WHERE sku = 'X' AND qty > 0
```
Retorna `affected_rows`. Se 0, estoque esgotado. Simples, eficiente, sem locks externos.
✅ Melhor custo-benefício quando há banco próprio da loja.

**Pessimistic Lock (SELECT FOR UPDATE):**
Bloqueia a linha durante a transação. Garante consistência, mas serializa operações.
❌ Baixo throughput sob alta concorrência; risco de deadlock.

**Reserva de Estoque (Soft Lock via Redis):**
```
DECRBY stock:SKU-X 1
→ se resultado >= 0: reserva válida (TTL de 10 min)
→ se resultado < 0: INCRBY stock:SKU-X 1 → rollback, estoque esgotado
```
✅ Alta performance, sem lock de banco. Requer reconciliação periódica com ERP.

**Distributed Lock (Redlock):**
Lock distribuído antes de qualquer operação de estoque. Serializa completamente.
❌ Overhead alto, ponto de falha, complexidade desnecessária quando atomic update resolve.

---

### Idempotência

Cada requisição de checkout recebe um `idempotencyKey` (gerado pelo cliente ou pelo BFF):

```
POST /checkout
Headers: Idempotency-Key: uuid-do-cliente

Servidor:
1. Verifica Redis/DB: já existe resposta para essa key?
   → SIM: retorna a resposta original (202 com orderId)
   → NÃO: processa e salva resultado com key (TTL: 24h)
```

Isso protege contra:
- Duplo clique do usuário
- Retry automático do client
- Reprocessamento após falha de rede

**Como testar que evita overselling:**
- Teste de concorrência: disparar N requisições simultâneas para o mesmo SKU com estoque=1. Verificar que apenas 1 pedido foi criado e N-1 receberam erro de estoque.
- Teste de idempotência: enviar a mesma requisição com o mesmo `Idempotency-Key` 3 vezes. Verificar que o retorno é idêntico e apenas 1 pedido existe no banco.
- Teste de race condition com banco: usar `Promise.all` nos testes automatizados simulando concorrência.

---

## Pergunta 5 — Mensageria, Resiliência, Contrato e IA

### Publicar mensagem antes ou depois de gravar o pedido?

**Regra: gravar primeiro, publicar depois.**

```
1. BEGIN TRANSACTION
2. INSERT INTO orders (id, status='PENDING', idempotency_key, ...)
3. COMMIT
4. PUBLISH message to queue (com orderId)
5. UPDATE orders SET status='QUEUED'
```

**Por que não antes?**
Se publicar na fila antes de gravar, o worker pode processar a mensagem antes do pedido existir no banco → pedido fantasma.

**Por que não numa transação única com a fila?**
Sem suporte a transações distribuídas (2PC) entre banco e fila, é arriscado. A solução é o padrão **Outbox**: gravar pedido e mensagem na mesma transação do banco (tabela `outbox`), e um job separado publica da outbox para a fila. Isso garante atomicidade sem 2PC.

---

### Prevenção de Pedido Fantasma e Mensagem Fantasma

**Pedido Fantasma** (mensagem sem pedido no banco):
- Nunca publicar antes de confirmar o INSERT.
- Worker sempre verifica se `orderId` existe antes de processar.

**Mensagem Fantasma** (pedido sem mensagem na fila):
- Usar padrão Outbox: pedido e evento na mesma transação.
- Job de reconciliação: verificar pedidos `PENDING` há mais de N minutos sem mensagem publicada e re-enfileirar.

---

### Retry, DLQ e Reconciliação

**Retry com Backoff Exponencial:**
- Tentativa 1: imediata
- Tentativa 2: 30s
- Tentativa 3: 2min
- Tentativa 4: 10min
- Após 4 falhas: mover para DLQ com payload original + erro + contexto

**DLQ:**
- Mensagens na DLQ disparam alerta imediato.
- Processo manual (ou semi-automático) de revisão e reprocessamento.
- Reter mensagens por 7 dias para auditoria.

**Reconciliação:**
- Job periódico (a cada 5–15 minutos): buscar pedidos com status `QUEUED` há mais de X minutos sem transição → re-enfileirar.
- Job diário: comparar pedidos `COMPLETED` no sistema com faturamentos confirmados no ERP.

---

### OpenAPI, Testes e Prompts de IA

O contrato OpenAPI está disponível no repositório em `/openapi.yaml`.

**Testes:**
- Unitários: regras de negócio (reserva de estoque, idempotência).
- Integração: fluxo completo POST /checkout → fila → worker → status.
- Concorrência: N requisições simultâneas para o mesmo SKU.
- Contract tests: validar respostas contra schema OpenAPI.

**Prompts de IA utilizados:** ver `PROMPTS.md` no repositório.
