CREATE TABLE IF NOT EXISTS fleet_dispatch_batch_orders (
  batch_id text NOT NULL REFERENCES fleet_dispatch_batches(id) ON DELETE CASCADE,
  order_id text NOT NULL REFERENCES fleet_orders(id) ON DELETE CASCADE,
  CONSTRAINT fleet_dispatch_batch_orders_pk PRIMARY KEY (batch_id, order_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS fleet_dispatch_batch_orders_order_unique
  ON fleet_dispatch_batch_orders (order_id);

INSERT INTO fleet_dispatch_batch_orders (batch_id, order_id)
SELECT batch.id, member.order_id
FROM fleet_dispatch_batches AS batch
CROSS JOIN LATERAL jsonb_array_elements_text(batch.order_ids) AS member(order_id)
JOIN fleet_orders AS fleet_order ON fleet_order.id = member.order_id
ON CONFLICT (order_id) DO NOTHING;
