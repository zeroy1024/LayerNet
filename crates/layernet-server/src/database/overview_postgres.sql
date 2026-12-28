-- Include one baseline, then count only consecutive readings from the same epoch.
-- Group both axes in the database so a remote server never sends a full day per node.
WITH readings AS (
    SELECT s.*,
           lag(minute) OVER w AS prev_minute,
           lag(rx) OVER w AS prev_rx, lag(tx) OVER w AS prev_tx,
           lag(counter_epoch) OVER w AS prev_epoch
    FROM samples s JOIN nodes n ON n.id = s.node_id
    WHERE n.network_id = $1 AND s.minute BETWEEN $2 AND $3
    WINDOW w AS (PARTITION BY s.node_id ORDER BY s.minute)
), deltas AS (
    SELECT node_id, minute,
           CASE WHEN rx >= prev_rx THEN rx - prev_rx END AS rx,
           CASE WHEN tx >= prev_tx THEN tx - prev_tx END AS tx
    FROM readings
    WHERE prev_minute = minute - 1 AND prev_epoch IS NOT DISTINCT FROM counter_epoch
)
SELECT node_id, minute,
       count(*) AS pairs, count(rx) AS rx_count, count(tx) AS tx_count,
       sum(rx)::text AS rx, sum(tx)::text AS tx,
       CASE WHEN grouping(minute) = 1 THEN
          json_agg(json_build_array(minute,rx,tx))
          FILTER (WHERE minute > $3 - 15)
       END::text AS recent
FROM deltas
GROUP BY GROUPING SETS ((node_id), (minute))
ORDER BY node_id, minute
