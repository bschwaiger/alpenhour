# Alpenhour

**Pick your hour to the mountains.** See when to drive from San Francisco to Donner Lake, Truckee, Lake Tahoe, Kirkwood or Bear Valley, with road conditions hour by hour, marked by color, shape and word.

- A departure planner for the next two days
- A map with forecast radar, chain control, CHP incidents and highway signs
- Slow stretches from measured traffic speeds
- An elevation profile colored by road conditions

## Run it

You need Python 3.10 or newer on macOS.

```bash
git clone https://github.com/bschwaiger/alpenhour
cd alpenhour
python3 run.py
```

The first run installs what it needs into the project folder. Each run downloads about 400 MB of public weather data, then opens the app in your browser. Run it again for fresh data.

With Claude Code, you can simply ask: "Set this up and run it."

## Before you drive

Alpenhour is unofficial and is not affiliated with Caltrans, CHP or NOAA. Check [Caltrans QuickMap](https://quickmap.dot.ca.gov/) and obey posted signs.

## Data

Weather from NOAA HRRR and the National Weather Service. Road data from Caltrans (CWWP2 and PeMS) and CHP. Routes and lake outline © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), via OSRM. Terrain from Mapzen Terrain Tiles on AWS (USGS 3DEP, SRTM, ETOPO1).

## License

The code is released under the MIT License. Map data keeps its own licenses, listed above.
