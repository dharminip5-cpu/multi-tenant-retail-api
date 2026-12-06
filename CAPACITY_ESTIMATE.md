# One-Page Capacity Estimate (1x Baseline vs. 10x Target Load)

## 1. Workload Assumptions

| Metric | 1x Expected Load | 10x Design Target | Notes |
| --- | ---: | ---: | --- |
| Supermarket branches (tenants) | 25 | **250** | Shared database with `branch_id` discriminator |
| Active SKUs per branch | 4,000 | **4,000** (1,000,000 total rows) | Indexed by `(branch_id, sku)` & `(branch_id, created_at, id)` |
| Staff users per branch | 20 | **20** (5,000 total rows) | JWT stateless auth; zero DB session table lookups |
| Daily POS orders per branch | 800 | **8,000** (2,000,000 orders/day chain-wide) | Avg. 6 line items per basket (12M `order_items`/day) |
| Peak hour share | 20% of daily in 1 hr | **20% in 1 hr** (400,000 orders/hr) | Evening rush (17:00–19:00 local) |
| Peak write RPS (orders + stock) | 11.1 RPS | **111 orders/sec** (~330 writes/sec w/ ledger) | Plus 3x burst factor = **333 orders/sec** |
| Read-to-write ratio | 6:1 | **6:1** | Barcode/SKU lookup, catalog browse, low-stock checks |
| **Total Peak API Throughput** | **~80 RPS** | **~800 RPS** (burst **~2,400 RPS**) | With p99 latency target < 50 ms |

---

## 2. Storage & Index Memory Footprint (12-Month Retention)

| Table | Avg Row Size | 10x Annual Rows | Data Size | Index Size | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| `products` | 280 B | 1.0 M | 0.28 GB | 0.25 GB | 0.53 GB |
| `orders` | 220 B | 730 M (or 30d hot: 60 M) | 13.2 GB (30d hot) | 11.4 GB | 24.6 GB |
| `order_items` | 110 B | 360 M (30d hot) | 39.6 GB (30d hot) | 21.6 GB | 61.2 GB |
| `inventory_movements` | 140 B | 420 M (30d hot) | 58.8 GB (30d hot) | 30.2 GB | 89.0 GB |
| `audit_logs` | 200 B | 60 M (30d hot) | 12.0 GB (30d hot) | 6.6 GB | 18.6 GB |
| **30-Day Hot Working Set** | — | **~900 M rows** | **~124 GB** | **~70 GB** | **~194 GB** |

- **Full 12-Month Archive (Cold + Hot)**: ~2.3 TB raw + indexes; partition `orders`, `order_items`, `inventory_movements`, and `audit_logs` monthly by `(branch_id, created_at)` and archive partitions > 90 days to object storage.
- **Hot Index Working Set in RAM**: Active `products` (0.53 GB) + last 24h `orders`/`movements` (~6.5 GB) fits comfortably in **16–32 GB DB buffer pool** for >99% cache hit rate.

---

## 3. Compute, Network & Architectural Controls for 10x Load

- **API Tier Sizing (Stateless)**:
  - Measured single-process Node.js throughput on local hardware: see `npm run benchmark` output.
  - At 800–2,400 RPS, run **4 stateless API workers** behind an L7 load balancer (2 vCPU, 2 GB RAM each = **8 vCPU / 8 GB RAM total**; < 40% utilization at 10x peak).
- **Database Tier Sizing & Scaling Path**:
  - **Stage A (Up to ~300 RPS / local branch clusters)**: SQLite WAL mode (`journal_mode=WAL`, `synchronous=NORMAL`, 64 MB page cache) handles thousands of concurrent reads/sec and ~500+ batched transactions/sec on NVMe SSD.
  - **Stage B (Full 10x Chain-Wide = 800–2,400 RPS)**: Move from single-file SQLite to **PostgreSQL 16 (8 vCPU, 32 GB RAM, NVMe SSD, PgBouncer transaction pooling)** with identical schema + native Row-Level Security (`CREATE POLICY branch_isolation USING (branch_id = current_setting('app.branch_id'))`) and range partitioning by month.
  - **Stage C (> 2,500 write RPS)**: Shard horizontally by `branch_id` (Citus or branch-group read replicas), since 100% of queries carry `branch_id` as the leading key (zero cross-branch joins).
- **Network Bandwidth**:
  - Avg JSON response payload ~1.2 KB × 2,400 burst RPS ≈ **2.88 MB/s (~23 Mbps)** egress — well within a 1 Gbps NIC even with gzip/brotli enabled.
- **Built-in 10x Load Protections Implemented in Code**:
  1. **Keyset Cursor Pagination** (`?cursor=...`): `O(log N)` via `(branch_id, created_at DESC, id DESC)` indexes instead of `O(N)` `OFFSET` scans.
  2. **Conditional Atomic Stock Decrements**: `UPDATE products SET stock_qty = stock_qty - @qty WHERE branch_id = @branch_id AND id = @id AND stock_qty >= @qty` prevents overselling without table locks.
  3. **Optimistic Concurrency Control (`version`)**: Prevents lost catalog updates under concurrent managers.
  4. **Idempotent Checkout (`Idempotency-Key`)**: Prevents duplicate orders during POS network retries.
  5. **Per-Tenant Token-Bucket Rate Limiting**: Caps noisy branches (`X-RateLimit-*` headers + `429`) so one busy store cannot degrade neighboring branches.
