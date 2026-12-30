// How the router treats an ambulance: it drives as a car by the legal rules (one-ways, turn restrictions),
// and may use private or destination-only roads only to start or end there, never to cut through.
const NEVER = 43_200; // seconds: the largest penalty Valhalla takes

export const AMBULANCE = Object.freeze({
  costing: 'auto',
  costing_options: {
    auto: {
      private_access_penalty: NEVER,
      destination_only_penalty: NEVER,
      use_tracks: 0, // farm and unpaved tracks
      use_living_streets: 0,
    },
  },
});
