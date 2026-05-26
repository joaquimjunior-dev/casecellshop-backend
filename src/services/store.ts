export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  sku: string;
  category: string;
  imageUrl: string;
}

export type OrderStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface Order {
  id: string;
  idempotencyKey: string;
  customerId: string;
  items: Array<{ productId: string; sku: string; quantity: number; unitPrice: number }>;
  totalAmount: number;
  status: OrderStatus;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  erpOrderId?: string;
}

// ---------- Seed Data ----------

export const PRODUCTS: Product[] = [
  {
    id: 'prod-001',
    sku: 'CASE-IP15-BLK',
    name: 'Capinha iPhone 15 Pro - Preta Fosca',
    description: 'Capinha premium em silicone fosco para iPhone 15 Pro. Proteção total nas bordas.',
    price: 49.9,
    category: 'iPhone',
    imageUrl: 'https://example.com/images/case-ip15-blk.jpg',
  },
  {
    id: 'prod-002',
    sku: 'CASE-SAM-S24-CLR',
    name: 'Capinha Samsung S24 Ultra - Transparente',
    description: 'Capinha transparente antiamarelo para Samsung Galaxy S24 Ultra.',
    price: 39.9,
    category: 'Samsung',
    imageUrl: 'https://example.com/images/case-sam-s24-clr.jpg',
  },
  {
    id: 'prod-003',
    sku: 'CASE-XIA-13-RED',
    name: 'Capinha Xiaomi 13 - Vermelha',
    description: 'Capinha colorida com acabamento brilhante para Xiaomi 13.',
    price: 29.9,
    category: 'Xiaomi',
    imageUrl: 'https://example.com/images/case-xia-13-red.jpg',
  },
  {
    id: 'prod-004',
    sku: 'CASE-MOTO-G84-BLU',
    name: 'Capinha Motorola Moto G84 - Azul',
    description: 'Capinha resistente a impactos para Moto G84. Certificação militar MIL-STD-810G.',
    price: 34.9,
    category: 'Motorola',
    imageUrl: 'https://example.com/images/case-moto-g84-blu.jpg',
  },
];

// Stock per SKU — simulates ERP stock data
export const STOCK: Record<string, number> = {
  'CASE-IP15-BLK': 100,
  'CASE-SAM-S24-CLR': 50,
  'CASE-XIA-13-RED': 3, // low stock — good for concurrency tests
  'CASE-MOTO-G84-BLU': 200,
};

// In-memory orders store
export const ORDERS = new Map<string, Order>();

// Idempotency key store: key -> orderId
export const IDEMPOTENCY_KEYS = new Map<string, string>();
