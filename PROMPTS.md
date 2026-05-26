# PROMPTS.md — Registro de Prompts de IA

Este arquivo documenta os prompts utilizados com IA (Claude) durante a elaboração deste desafio técnico, conforme solicitado no enunciado.

---

## 1. Estrutura do projeto e decisões arquiteturais

**Prompt:**
> "Estou fazendo um desafio técnico sênior de backend para uma empresa de e-commerce. O contexto é: ERP monolítico com MySQL, loja virtual consumindo ERP via REST síncrona, hipercrescimento causando 3 problemas: performance da vitrine, overselling no checkout e falta de resiliência. Stack: Node.js + TypeScript. Me ajude a estruturar um serviço pequeno mas que demonstre raciocínio sênior em: cache com TTL e stampede prevention, checkout assíncrono com fila e worker, reserva de estoque atômica, idempotência, observabilidade com logs estruturados/métricas/traces. Use dados em memória, sem Redis ou banco real."

**Como foi usado:** O prompt gerou o esqueleto arquitetural. Cada componente foi revisado, ajustado e expandido manualmente para garantir coerência com os requisitos do desafio.

---

## 2. Prevenção de cache stampede

**Prompt:**
> "Qual é a melhor forma de implementar prevenção de cache stampede em Node.js sem Redis? Explique as opções: mutex lock, probabilistic early expiration e stale-while-revalidate. Me dê um exemplo de implementação em TypeScript usando um Map em memória."

**Como foi usado:** A resposta orientou o design do método `acquireLock` na classe `InMemoryCache`. A lógica foi adaptada para o contexto single-process do desafio, com comentário explicando como evoluir para Redlock em ambiente distribuído.

---

## 3. Reserva atômica de estoque para prevenir overselling

**Prompt:**
> "Como implementar reserva atômica de estoque em Node.js para prevenir overselling em cenários de alta concorrência? Compare: SELECT FOR UPDATE, UPDATE condicional, Redis DECRBY, distributed lock. Qual é a melhor opção para um serviço Node.js com dados em memória simulando Redis?"

**Como foi usado:** A análise de trade-offs fundamentou a escolha do padrão `withLock` (mutex por SKU) + decremento atômico no `stockService.ts`. Em produção, o comentário no código indica a migração para Redis `DECRBY` + Lua script.

---

## 4. Idempotência no checkout

**Prompt:**
> "Como implementar idempotência em um endpoint POST /checkout em Node.js/Express? O cliente pode enviar o mesmo pedido múltiplas vezes (duplo clique, retry automático). Quero que o header Idempotency-Key funcione como no Stripe. Me mostre o fluxo e um exemplo de implementação."

**Como foi usado:** Implementação do fluxo no `checkout.ts`, usando `IDEMPOTENCY_KEYS` Map para armazenar `key → orderId`. A revisão incluiu a adição do teste de idempotência garantindo que o estoque só é deduzido uma vez.

---

## 5. Worker assíncrono e padrão Outbox

**Prompt:**
> "Qual é o risco de publicar uma mensagem na fila antes de gravar o pedido no banco? Explique o padrão Outbox e como ele resolve o problema de pedidos fantasma e mensagens fantasma em sistemas distribuídos."

**Como foi usado:** Fundamentou a decisão de arquitetura documentada na Pergunta 5 das respostas conceituais e a ordem de operações no `checkout.ts`: INSERT → COMMIT → PUBLISH, com reconciliação como fallback.

---

## 6. Estrutura de logs e traces para observabilidade

**Prompt:**
> "Quais campos são obrigatórios em logs estruturados para um serviço de e-commerce com checkout assíncrono? Como conectar traces distribuídos entre HTTP request, worker de fila e chamada ao ERP usando OpenTelemetry (ou stub equivalente) em Node.js?"

**Como foi usado:** Definiu os campos obrigatórios (`correlationId`, `requestId`, `orderId`, `event`, `durationMs`) e a estrutura do `tracing.ts` com propagação de `traceId` via W3C TraceContext headers.

---

## Nota sobre uso responsável de IA

Todos os outputs gerados pela IA foram:
1. **Revisados criticamente** — nenhum código foi aceito sem leitura e compreensão linha a linha.
2. **Adaptados ao contexto** — ajustados para o enunciado do desafio, trade-offs reais e limitações de um serviço em memória.
3. **Expandidos manualmente** — testes de concorrência, tratamento de edge cases e comentários explicativos foram adicionados pelo autor.
4. **Questionados quando necessário** — outputs incorretos ou over-engineered foram descartados e re-promtados com contexto mais específico.
