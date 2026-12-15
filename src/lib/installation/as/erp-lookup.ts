import sql from "mssql";
import { getErpPool } from "@/lib/erp";
import { fetchDispatchRowsByOrderNumber } from "@/lib/dispatch";
import { detectAsModel, type AsModel } from "@/lib/installation/as/models";

export type AsErpOrderInfo = {
  customerName: string | null;
  phone: string | null;
  address: string | null;
  /** 쇼핑몰 주문번호들 (콤마 구분) */
  orderNumbers: string | null;
  /** YYYY-MM-DD. 납기일 */
  dueDate: string | null;
  /** YYYY-MM-DD. 실제 출고일 (MM_QTIO 출고). 내부단 등 출고 기록이 없으면 null */
  shipDate: string | null;
  /** 품목 요약 (「품목 x수량 / …」) */
  items: string | null;
  model: AsModel | null;
};

const ymd = (v: string | null | undefined) =>
  v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null;

/**
 * A/S 접수용 주문 조회. 주문번호(쇼핑몰 주문번호·ERP 수주번호·출고번호)로 ERP 를 찾는다.
 * 고객·주소는 설치 큐 수동 추가와 같은 조회를 쓰고, 출고일은 출고 수불(MM_QTIO, 010)에서 따로 읽는다.
 * 못 찾으면 null.
 */
export async function lookupErpOrderForAs(orderNo: string): Promise<AsErpOrderInfo | null> {
  const no = orderNo.trim();
  if (!no) return null;
  const rows = await fetchDispatchRowsByOrderNumber(no);
  if (rows.length === 0) return null;
  const row = rows[0];

  const pool = await getErpPool();
  const ship = await pool
    .request()
    .input("orderNo", sql.NVarChar(50), no)
    .query<{ ship_date: string | null }>(`
      SELECT MIN(Q.DT_IO) AS ship_date
      FROM NEOE.MM_QTIO Q
      WHERE Q.CD_COMPANY = '1000'
        AND Q.FG_IO = '010'
        AND Q.NO_PSO_MGMT IN (
          SELECT S.NO_SO FROM NEOE.SA_SOL S
          WHERE S.CD_COMPANY = '1000' AND S.NO_HST = 0
            AND (S.NO_ORDER_ON = @orderNo OR S.NO_SO = @orderNo)
          UNION
          SELECT G.NO_SO FROM NEOE.SA_GIRL G
          WHERE G.CD_COMPANY = '1000' AND G.NO_GIR = @orderNo
        )
    `);

  return {
    customerName: row.customer_name?.trim() || null,
    phone: row.phone?.trim() || null,
    address: row.address?.trim() || null,
    orderNumbers: row.order_numbers,
    dueDate: ymd(row.due_date),
    shipDate: ymd(ship.recordset[0]?.ship_date ?? null),
    items: row.memo,
    model: detectAsModel(row.memo),
  };
}
