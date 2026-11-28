-- ล้างข้อมูลทดสอบ: ลบผู้เล่น TEST-% และคืนจำนวนรางวัลที่ใช้ไป
-- ไม่แตะผู้เล่นจริง

with del as (
  delete from ld_spins s
   using ld_players p
   where s.player_id = p.id and p.xpoker_player_id like 'TEST-%'
  returning s.prize_id
)
update ld_prizes pr
   set qty_remaining = pr.qty_remaining + c.n
  from (select prize_id, count(*)::int as n from del group by prize_id) c
 where pr.id = c.prize_id;

-- แคมเปญ (บุนทาดหลวง): ลบ hands / สิทธิ์ / ผลหมุนของผู้เล่น TEST-% แล้วคำนวณจำนวนรางวัลใหม่
delete from ld_wheel_spins s      using ld_players p where s.player_id = p.id and p.xpoker_player_id like 'TEST-%';
delete from ld_spin_adjustments a using ld_players p where a.player_id = p.id and p.xpoker_player_id like 'TEST-%';
delete from ld_hands_log l        using ld_players p where l.player_id = p.id and p.xpoker_player_id like 'TEST-%';
delete from ld_player_hands h     using ld_players p where h.player_id = p.id and p.xpoker_player_id like 'TEST-%';
-- import: แถวของ ID ทดสอบ แล้วลบ import ที่ไม่เหลือแถว / ประวัติ (import ที่มีแต่ข้อมูลทดสอบ)
delete from ld_hand_import_rows where xpoker_player_id like 'TEST-%';
delete from ld_hand_imports i
 where not exists (select 1 from ld_hand_import_rows r where r.import_id = i.id)
   and not exists (select 1 from ld_hands_log l where l.import_id = i.id);
update ld_wheel_prizes wp
   set qty_remaining = wp.qty_total - coalesce((select count(*) from ld_wheel_spins s where s.prize_id = wp.id), 0);

delete from ld_players where xpoker_player_id like 'TEST-%';


-- banner ทดสอบ (Postman folder 7)
delete from ld_banners where title like 'TEST %';

-- ความคิดเห็นทดสอบ (Postman folder 8) — ข้อความขึ้นต้น "TEST"
delete from ld_comments where message like 'TEST%';

-- โปรทดสอบที่สร้างผ่าน API (Postman folder 9) — code ขึ้นต้น "test-"
delete from ld_hand_import_rows r using ld_wheel_stakes s, ld_wheels w, ld_campaigns c
 where r.stake_id = s.id and s.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_hand_imports i using ld_campaigns c where i.campaign_id = c.id and c.code like 'test-%';
delete from ld_wheel_spins sp     using ld_wheels w, ld_campaigns c where sp.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_spin_adjustments a using ld_wheels w, ld_campaigns c where a.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_hands_log l    using ld_wheel_stakes s, ld_wheels w, ld_campaigns c where l.stake_id = s.id and s.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_player_hands h using ld_wheel_stakes s, ld_wheels w, ld_campaigns c where h.stake_id = s.id and s.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_wheel_prizes p using ld_wheels w, ld_campaigns c where p.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_wheel_stakes s using ld_wheels w, ld_campaigns c where s.wheel_id = w.id and w.campaign_id = c.id and c.code like 'test-%';
delete from ld_wheels w using ld_campaigns c where w.campaign_id = c.id and c.code like 'test-%';
delete from ld_campaigns where code like 'test-%';

-- admin ทดสอบ (สร้างจาก Postman folder 5) — ลบท้ายสุด (หลังลบข้อมูลที่ admin นี้สร้าง)
delete from ld_comment_replies where admin_id in (select id from ld_admins where username like 'test-%');
delete from ld_player_clubs   where added_by in (select id from ld_admins where username like 'test-%');
delete from ld_admins where username like 'test-%';

-- ตรวจผล: qty_remaining ควรเท่า qty_total ถ้ายังไม่มีผู้เล่นจริงหมุน
select code, qty_total, qty_remaining from ld_prizes order by sort_order;