// Legacy tool-free replies were normalized without proof of the public header.
// Keep their original audit records but never feed them back to a model.
export const trustedProjectionSql=`(p.kind<>'reply' OR NOT EXISTS (
 SELECT 1 FROM assistant_inputs origin JOIN assistant_route_batch_inputs bi ON bi.input_id=coalesce(origin.parent_input_id,origin.input_id)
 JOIN router_epoch_batches eb ON eb.batch_id=bi.batch_id
 WHERE origin.input_id=p.input_id AND coalesce(json_extract(eb.content,'$.publicReplyProtocol'),json_extract(eb.content,'$.frozenBatch.publicReplyProtocol'),json_extract(eb.content,'$.frozenBatch.frozenBatch.publicReplyProtocol'),0)<>1
))`
