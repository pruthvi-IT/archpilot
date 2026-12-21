import '../../core/network/api_client.dart';

class CatalogApi {
  final ApiClient api;
  const CatalogApi(this.api);
  Future<String> fetch(Uri uri) async => (await api.get(uri)).body;
}
