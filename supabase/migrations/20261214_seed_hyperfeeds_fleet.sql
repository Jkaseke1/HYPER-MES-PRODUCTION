-- Seed Hyperfeeds delivery trucks & assigned drivers into fleet_vehicles
-- Safe & idempotent: updates existing matching registrations or inserts if missing.

WITH seed_fleet(registration_number, make_model, vehicle_type, ownership, capacity_tons, assigned_driver_name) AS (
  VALUES
    ('AGZ1065',  'Shacman X3000',    'horse_trailer', 'owned', 30, 'Tinashe Mutsererwa'),
    ('AEC5643',  'UD Trucks UD80',   'rigid_truck',   'owned',  8, 'Kelvin Chiota'),
    ('AFE9144',  'MAN Truck',        'horse_trailer', 'owned', 30, 'Kudzie Mararanda'),
    ('AGJ8855',  'Shacman X3000',    'horse_trailer', 'owned', 30, 'Simon Mujere'),
    ('AGJ8744',  'Shacman H3000',    'horse_trailer', 'owned', 30, 'Foster Tigere'),
    ('AGK4207',  'Mitsubishi Fuso',  'rigid_truck',   'owned',  8, 'Yolisha'),
    ('AHG 2020', 'Toyota Dyna',      'rigid_truck',   'owned',  4, 'Elias Ngwerume')
),
updated AS (
  UPDATE public.fleet_vehicles fv
  SET
    make_model = sf.make_model,
    vehicle_type = sf.vehicle_type,
    ownership = sf.ownership,
    capacity_tons = sf.capacity_tons,
    assigned_driver_name = sf.assigned_driver_name
  FROM seed_fleet sf
  WHERE UPPER(REPLACE(fv.registration_number, ' ', '')) = UPPER(REPLACE(sf.registration_number, ' ', ''))
  RETURNING UPPER(REPLACE(fv.registration_number, ' ', '')) AS norm_reg
)
INSERT INTO public.fleet_vehicles (
  registration_number,
  make_model,
  vehicle_type,
  ownership,
  capacity_tons,
  current_odometer_km,
  status,
  assigned_driver_name
)
SELECT
  sf.registration_number,
  sf.make_model,
  sf.vehicle_type,
  sf.ownership,
  sf.capacity_tons,
  0,
  'available',
  sf.assigned_driver_name
FROM seed_fleet sf
WHERE NOT EXISTS (
  SELECT 1
  FROM public.fleet_vehicles fv
  WHERE UPPER(REPLACE(fv.registration_number, ' ', '')) = UPPER(REPLACE(sf.registration_number, ' ', ''))
);
