//! A wide first-to-second ratio gap and tyre slip let the Chaparral 2D reach the engine shift point
//! while second gear would still ask for first once the one-second downshift hold expires.

use std::path::PathBuf;

use lc_ai::SimWorld;
use lc_sim::PhysicsModel;
use lc_sim::abi::{self, InputCommand, SAB_TOTAL_BYTES};

#[test]
#[allow(clippy::cast_possible_truncation)]
fn chaparral_2d_stays_in_second_at_full_throttle() {
    let path = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(
            || {
                PathBuf::from(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../target/lc-sim-oracle"
                ))
            },
            Into::into,
        )
        .join("fleet/chaparral-2d.json");
    if !path.exists() && std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none() {
        println!("SKIP  Chaparral 2D fleet config not exported");
        return;
    }
    let config = std::fs::read_to_string(path).expect("Chaparral 2D fleet config");
    let registration = format!(r#"{{"config":{config},"carId":"chaparral-2d"}}"#);
    for model in [PhysicsModel::V3, PhysicsModel::V4] {
        let mut world = SimWorld::on_flat_ground().with_physics_model(model);
        world.register_car_config_json(60, &registration).unwrap();
        world.spawn_car(0, 60, 0.0, 0.0, 0.0, 0.0, 25.0).unwrap();
        let mut sab = vec![0; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = 1.0;
        let mut gears = vec![world.cars()[0].vehicle.gear];
        let mut first_shift_rpm = None;
        // Six seconds covers the original 1→2→1→2 hunt and the hold after the last shift.
        for tick in 0..3000 {
            if tick % 25 == 0 {
                let car = &world.cars()[0].vehicle;
                cmd.steer =
                    (0.1 * (car.angular_velocity.y + 2.0 * car.ez.x)).clamp(-1.0, 1.0) as f32;
            }
            cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
            world.step_sab_image(&mut sab, 1).unwrap();
            let car = &world.cars()[0].vehicle;
            if gears.last() != Some(&car.gear) {
                gears.push(car.gear);
                first_shift_rpm.get_or_insert(car.auto_shift_in.road_rpm);
            }
        }
        assert_eq!(gears, [1, 2], "{model:?}");
        // V3 still takes the earlier engine-speed shift below the road-speed margin.
        let schedule = &world.cars()[0].vehicle.auto_shift_schedule;
        let margin = schedule.upshift_rpm - schedule.downshift_margin_rpm;
        assert_eq!(
            first_shift_rpm.unwrap() >= margin,
            model == PhysicsModel::V4,
            "{model:?}"
        );
    }
}
