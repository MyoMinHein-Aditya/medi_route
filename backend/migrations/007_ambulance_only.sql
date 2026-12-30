-- Only ambulances are routed: trips no longer record a vehicle. Old values are kept.
ALTER TABLE nav_trips ALTER COLUMN vehicle DROP NOT NULL;
