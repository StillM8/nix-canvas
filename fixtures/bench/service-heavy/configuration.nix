{ config, lib, pkgs, ... }: {
  fileSystems."/" = { device = "/dev/sda1"; fsType = "ext4"; };
  boot.loader.grub.enable = true;
  boot.loader.grub.devices = [ "/dev/sda" ];
  system.stateVersion = "26.11";
  networking.hostName = "bench-services";

  # Many services, each with its own package. The service-package scope
  # walks all of them.
  services.nginx.enable = true;
  services.postgresql.enable = true;
  services.redis.enable = true;
  services.prometheus.enable = true;
  services.grafana.enable = true;
  services.minio.enable = true;
  services.syncthing.enable = true;
  services.openssh.enable = true;
  services.printing.enable = true;
  services.avahi.enable = true;
  services.blueman.enable = true;
  services.tor.enable = true;
  services.nginx.virtualHosts."site.local" = {
    locations."/" = { proxyPass = "http://127.0.0.1:3000"; };
  };
  environment.systemPackages = with pkgs; [ curl jq ripgrep git htop ];
}
