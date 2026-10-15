package metrics

import (
	"maps"
	"slices"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
)

// poolCollector reports each pgxpool's stats, labelled by the pool's name.
type poolCollector struct {
	pools map[string]*pgxpool.Pool

	acquiredConns     *prometheus.Desc
	idleConns         *prometheus.Desc
	totalConns        *prometheus.Desc
	maxConns          *prometheus.Desc
	acquireCount      *prometheus.Desc
	acquireDuration   *prometheus.Desc
	emptyAcquireCount *prometheus.Desc
	canceledAcquires  *prometheus.Desc
}

// NewPoolCollector returns a collector of the given pools' stats, keyed by the
// name each is labelled with.
func NewPoolCollector(pools map[string]*pgxpool.Pool) prometheus.Collector {
	desc := func(name, help string) *prometheus.Desc {
		return prometheus.NewDesc("pgxpool_"+name, help, []string{"pool"}, nil)
	}

	return &poolCollector{
		pools:             pools,
		acquiredConns:     desc("acquired_conns", "Connections currently acquired."),
		idleConns:         desc("idle_conns", "Connections currently idle."),
		totalConns:        desc("total_conns", "Connections currently open."),
		maxConns:          desc("max_conns", "The pool's size."),
		acquireCount:      desc("acquire_count_total", "Successful acquires."),
		acquireDuration:   desc("acquire_duration_seconds_total", "Time spent in successful acquires."),
		emptyAcquireCount: desc("empty_acquire_count_total", "Acquires that waited for a connection."),
		canceledAcquires:  desc("canceled_acquire_count_total", "Acquires cancelled by their context."),
	}
}

// Describe sends every metric's description.
func (c *poolCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range []*prometheus.Desc{
		c.acquiredConns, c.idleConns, c.totalConns, c.maxConns,
		c.acquireCount, c.acquireDuration, c.emptyAcquireCount, c.canceledAcquires,
	} {
		ch <- d
	}
}

// Collect reads each pool's stats.
func (c *poolCollector) Collect(ch chan<- prometheus.Metric) {
	for _, name := range slices.Sorted(maps.Keys(c.pools)) {
		stat := c.pools[name].Stat()

		gauge := func(d *prometheus.Desc, v float64) {
			ch <- prometheus.MustNewConstMetric(d, prometheus.GaugeValue, v, name)
		}
		counter := func(d *prometheus.Desc, v float64) {
			ch <- prometheus.MustNewConstMetric(d, prometheus.CounterValue, v, name)
		}

		gauge(c.acquiredConns, float64(stat.AcquiredConns()))
		gauge(c.idleConns, float64(stat.IdleConns()))
		gauge(c.totalConns, float64(stat.TotalConns()))
		gauge(c.maxConns, float64(stat.MaxConns()))
		counter(c.acquireCount, float64(stat.AcquireCount()))
		counter(c.acquireDuration, stat.AcquireDuration().Seconds())
		counter(c.emptyAcquireCount, float64(stat.EmptyAcquireCount()))
		counter(c.canceledAcquires, float64(stat.CanceledAcquireCount()))
	}
}
