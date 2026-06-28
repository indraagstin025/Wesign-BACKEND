export default class GetDashboardStats {
  constructor(adminRepository) {
    this.adminRepository = adminRepository;
  }
  async execute() {
    const realCounts = await this.adminRepository.getSystemStats();
    const trafficLogs = await this.adminRepository.getTrafficStats();

    const trafficMap = {};
    for (let i = 0; i < 24; i++) {
      const hourLabel = `${i.toString().padStart(2, "0")}:00`;
      trafficMap[hourLabel] = 0;
    }

    trafficLogs.forEach((log) => {
      const date = new Date(log.createdAt);
      const hour = date.getHours();
      const label = `${hour.toString().padStart(2, "0")}:00`;

      if (trafficMap[label] !== undefined) {
        trafficMap[label]++;
      }
    });

    const realTrafficData = Object.keys(trafficMap).map((key) => ({
      name: key,
      requests: trafficMap[key],
    }));

    const trends = await this.adminRepository.getTrendsStats();

    return {
      counts: {
        users: realCounts.totalUsers,
        documents: realCounts.totalDocuments,
        groups: realCounts.totalGroups,
        verifications: realCounts.totalSignatures,
      },
      traffic: realTrafficData,
      trends,
    };
  }
}
